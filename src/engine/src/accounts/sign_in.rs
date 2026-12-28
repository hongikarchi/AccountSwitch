//! Signing an account in or out with its CLI (SPEC 2.1). Of what the CLI prints only the address and
//! the one-time code are taken, kept in memory while it runs, and never written down.

use std::{
    path::PathBuf,
    sync::mpsc::{self, Receiver, Sender},
    thread,
};

use serde_json::{json, Value};

use super::{
    minutes,
    profiles::new_id,
    status::{for_account, status, Status, CODEX_IN_FILE, LOGIN_REQUIRED},
    switching::adopt,
    Accounts, Failed, State,
};
use crate::{
    javascript::{is_space, iso, now, trim},
    programs::{of_windows, Provider},
    running::{hidden, Cancel, Run},
};

/// Signing in can wait for a link in a mail.
const MINUTES: u32 = 10;
/// So much of what the CLI prints is looked at.
const MOST_OUTPUT: usize = 16 * 1024;
/// The only addresses that the app shows.
const SIGN_IN_HOSTS: [&str; 4] = [
    "claude.com",
    "claude.ai",
    "platform.claude.com",
    "auth.openai.com",
];
const CANCELLED: &str = "LOGIN_CANCELLED";
const TIMED_OUT: &str = "LOGIN_TIMEOUT";

#[derive(Clone, Copy, PartialEq)]
pub enum Way {
    /// The app shows the address, and the user opens it in a browser of their choice.
    Address,
    /// The CLI opens the default browser.
    Browser,
    Logout,
}

/// The last sign-in or sign-out of a service, over or not.
pub struct SignIn {
    pub provider: Provider,
    id: String,
    profile: String,
    way: Way,
    state: &'static str,
    started_at: Option<String>,
    expires_at: Option<String>,
    /// Gone once it is over: then it is of no use, and secret.
    prompt: Option<Prompt>,
    reason: Option<&'static str>,
    cancel: Cancel,
    /// What the CLI reads.
    input: Option<Sender<Vec<u8>>>,
    stopped: Option<&'static str>,
    device_code_is_off: bool,
}

#[derive(Default)]
struct Prompt {
    url: Option<String>,
    /// Codex's one-time code, to type there.
    code: Option<String>,
    /// Claude waits for the code that the page shows after approval.
    needs_code: bool,
    code_sent: bool,
}

impl SignIn {
    pub fn is_busy(&self) -> bool {
        ["running", "stopping"].contains(&self.state)
    }

    pub fn cancel(&mut self) {
        self.stop(CANCELLED);
    }

    fn stop(&mut self, reason: &'static str) {
        if self.is_busy() {
            self.stopped.get_or_insert(reason);
            self.state = "stopping";
            self.cancel.cancel();
        }
    }

    /// As the page gets it.
    pub fn row(&self) -> Value {
        let mut row = json!({
            "id": self.id,
            "provider": self.provider.id(),
            "profileId": self.profile,
            "state": self.state,
            "startedAt": self.started_at,
            "operation": if self.way == Way::Logout { "logout" } else { "login" },
        });
        if self.way != Way::Logout {
            let address = self.way == Way::Address;
            row["mode"] = if address { "address" } else { "browser" }.into();
            row["expiresAt"] = json!(self.expires_at);
        }
        if let Some(prompt) = &self.prompt {
            row["prompt"] = json!({ "needsCode": prompt.needs_code });
            for (name, text) in [("url", &prompt.url), ("code", &prompt.code)] {
                if let Some(text) = text {
                    row["prompt"][name] = text.as_str().into();
                }
            }
            if prompt.code_sent {
                row["prompt"]["codeSent"] = true.into();
            }
        }
        if let Some(reason) = self.reason {
            row["reason"] = reason.into();
        }
        row
    }

    /// Takes the address and the code from what the CLI has printed so far.
    fn look(&mut self, printed: &[&[u8]]) {
        let (true, Some(prompt)) = (self.state == "running", &mut self.prompt) else {
            return;
        };
        for printed in printed {
            let seen = plain(&String::from_utf8_lossy(printed));
            if prompt.url.is_none() {
                prompt.url = sign_in_address(&seen).map(str::to_owned);
            }
            if self.provider == Provider::Codex {
                if self.way == Way::Address && prompt.code.is_none() {
                    prompt.code = one_time_code(&seen).map(str::to_owned);
                }
                let off = "device code login is not enabled";
                self.device_code_is_off |= seen.to_ascii_lowercase().contains(off);
            }
        }
    }
}

impl State {
    pub fn is_signing_in(&self, provider: Provider) -> bool {
        let mut own = self.sign_ins.iter().filter(|it| it.provider == provider);
        own.any(SignIn::is_busy)
    }

    pub fn sign_in_rows(&self) -> Value {
        self.sign_ins.iter().map(SignIn::row).collect()
    }

    fn sign_in(&mut self, provider: Provider) -> Option<&mut SignIn> {
        self.sign_ins.iter_mut().find(|it| it.provider == provider)
    }

    pub fn cancel_sign_in(&mut self, provider: Provider) -> Value {
        if let Some(own) = self.sign_in(provider) {
            own.cancel();
        }
        self.sign_in_rows()
    }

    /// Gives Claude Code the code that the page showed after approval.
    pub fn submit_code(&mut self, provider: Provider, code: &str) -> Result<Value, Failed> {
        let own = self.sign_in(provider).filter(|it| it.state == "running");
        let waiting = own.and_then(|own| {
            let needed = own.prompt.as_ref().is_some_and(|it| it.needs_code);
            (needed && own.input.is_some()).then_some(own)
        });
        let own = waiting.ok_or(Failed::Known("LOGIN_NOT_WAITING"))?;
        let code = trim(code);
        let is_code =
            (4..=2048).contains(&code.len()) && code.bytes().all(|it| it.is_ascii_graphic());
        if !is_code {
            return Err(Failed::Known("INVALID_INPUT"));
        }
        if let Some(input) = &own.input {
            // It can come after the CLI has ended: how that went is what the user is told.
            let _ = input.send(format!("{code}\n").into_bytes());
        }
        if let Some(prompt) = &mut own.prompt {
            prompt.code_sent = true;
        }
        Ok(own.row())
    }
}

impl Accounts {
    /// Begins it and gives the row of it. `id` is an account that `folder` belongs to, `None` for the one
    /// in use.
    pub fn sign_in(
        &'static self,
        state: &mut State,
        provider: Provider,
        id: &str,
        folder: Option<PathBuf>,
        way: Way,
    ) -> Result<Value, Failed> {
        let program = provider.program().ok_or(Failed::Known("CLI_UNAVAILABLE"))?;
        let codex = provider == Provider::Codex;
        let mut command = hidden(program);
        for_account(&mut command, provider, folder.as_deref());
        if codex {
            command.arg(if way == Way::Logout {
                "logout"
            } else {
                "login"
            });
            if way == Way::Address {
                // An address and a one-time code for any browser; none is opened.
                command.arg("--device-auth");
            }
            command.args(CODEX_IN_FILE);
            command.args(["-c", "forced_login_method=\"chatgpt\""]);
        } else {
            command.args(match way {
                Way::Logout => &["auth", "logout"][..],
                _ => &["auth", "login", "--claudeai"],
            });
        }
        let mut input = None;
        let mut given = None;
        if way == Way::Address && !codex {
            // Claude Code opens the program that BROWSER names. One that does nothing keeps every browser
            // closed, and Claude Code prints the address to go on elsewhere.
            let nothing = match cfg!(windows) {
                true => of_windows("where.exe"),
                false => "/usr/bin/true".into(),
            };
            command.env("BROWSER", nothing);
            let (send, receive) = mpsc::channel();
            (input, given) = (Some(send), Some(receive));
        }
        let started = now();
        let cancel = Cancel::default();
        let own = SignIn {
            provider,
            id: new_id(),
            profile: id.to_owned(),
            way,
            state: "running",
            started_at: iso(started as f64),
            expires_at: iso(started as f64 + minutes(MINUTES).as_millis() as f64),
            prompt: (way != Way::Logout).then(|| Prompt {
                needs_code: input.is_some(),
                ..Prompt::default()
            }),
            reason: None,
            cancel: cancel.clone(),
            input,
            stopped: None,
            device_code_is_off: false,
        };
        let row = own.row();
        let id = id.to_owned();
        // Before it counts as running, or a system that has no thread to give would leave it so for ever.
        // The thread looks at the state only after this.
        thread::spawn(move || {
            let code = self.wait_for_cli(provider, &mut command, given, cancel);
            self.finish_sign_in(provider, &id, folder, way, code);
        });
        match state.sign_in(provider) {
            Some(before) => *before = own,
            None => state.sign_ins.push(own),
        }
        Ok(row)
    }

    /// The exit code, or `None` when the CLI could not be started or was ended.
    fn wait_for_cli(
        &self,
        provider: Provider,
        command: &mut std::process::Command,
        input: Option<Receiver<Vec<u8>>>,
        cancel: Cancel,
    ) -> Option<i32> {
        let mut look = |output: &[u8], errors: &[u8]| {
            if let Some(own) = self.state().sign_in(provider) {
                own.look(&[output, errors]);
            }
        };
        let run = Run {
            most: MOST_OUTPUT,
            input,
            cancel,
            watch: Some(&mut look),
            ..Run::within(minutes(MINUTES))
        };
        let ended = run.of(command).ok()?;
        if let Some(own) = self.state().sign_in(provider) {
            // What it printed last came after the last look.
            own.look(&[ended.output.as_bytes(), ended.errors.as_bytes()]);
            if ended.timed_out {
                own.stop(TIMED_OUT);
            }
        }
        ended.code
    }

    fn finish_sign_in(
        &self,
        provider: Provider,
        id: &str,
        folder: Option<PathBuf>,
        way: Way,
        code: Option<i32>,
    ) {
        let stopped = self
            .state()
            .sign_in(provider)
            .is_some_and(|it| it.stopped.is_some());
        // Until this is known it counts as running.
        let worked = code == Some(0) && !stopped && self.is_done(provider, id, folder, way);
        let mut state = self.state();
        if let Some(own) = state.sign_in(provider) {
            (own.state, own.reason) = match own.stopped {
                Some(CANCELLED) => ("cancelled", own.stopped),
                Some(_) => ("failed", own.stopped),
                None if worked => ("succeeded", None),
                None if own.device_code_is_off => ("failed", Some("DEVICE_LOGIN_DISABLED")),
                None => ("failed", Some("LOGIN_FAILED")),
            };
            own.prompt = None;
            own.input = None;
        }
        self.changed.notify_all();
    }

    /// Whether the CLI says so too.
    fn is_done(&self, provider: Provider, id: &str, folder: Option<PathBuf>, way: Way) -> bool {
        let now = self.state().profiles.directory(provider, id);
        let Ok(now) = now else {
            return false;
        };
        let status = status(provider, now.as_deref());
        if way == Way::Logout {
            return matches!(status, Status::Not(LOGIN_REQUIRED));
        }
        let signed_in = matches!(status, Status::SignedIn);
        if signed_in && folder.is_none() {
            let state = self.state();
            let own = state.profiles.folder(provider, id);
            // The sign-in worked all the same; the next switch sets this login aside.
            let _ = own.and_then(|own| adopt(provider, &own));
        }
        signed_in
    }
}

/// The text without colours and without the links (OSC 8) that terminals show.
fn plain(text: &str) -> String {
    let mut plain = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(at) = rest.find('\x1b') {
        plain += &rest[..at];
        let from = &rest[at..];
        let length = link(from).or_else(|| colour(from));
        if length.is_none() {
            plain.push('\x1b');
        }
        rest = &from[length.unwrap_or(1)..];
    }
    plain + rest
}

/// How long `\x1b]8;[^\x07\x1b]*(?:\x07|\x1b\\)` is.
fn link(text: &str) -> Option<usize> {
    let inside = text.strip_prefix("\x1b]8;")?;
    let end = inside.find(['\x07', '\x1b'])?;
    let mark = if inside[end..].starts_with('\x07') {
        1
    } else {
        inside[end..].starts_with("\x1b\\").then_some(2)?
    };
    Some(text.len() - inside.len() + end + mark)
}

/// How long `\x1b\[[0-9;?]*[A-Za-z]` is.
fn colour(text: &str) -> Option<usize> {
    let inside = text.strip_prefix("\x1b[")?;
    let end = inside.find(|it: char| !it.is_ascii_digit() && !";?".contains(it))?;
    let last = inside[end..].starts_with(|it: char| it.is_ascii_alphabetic());
    last.then_some(text.len() - inside.len() + end + 1)
}

/// The first address of a sign-in host.
fn sign_in_address(text: &str) -> Option<&str> {
    let mut rest = text;
    while let Some(at) = rest.find("https://") {
        let from = &rest[at..];
        let ends = |it: char| is_space(it) || "\"'<>\x07\x1b".contains(it);
        let (address, after) = from.split_at(from.find(ends).unwrap_or(from.len()));
        let host = address["https://".len()..]
            .split_once('/')
            .map(|(host, _)| host);
        if host.is_some_and(|host| SIGN_IN_HOSTS.contains(&host)) {
            return Some(address);
        }
        rest = after;
    }
    None
}

/// `\b[A-Z0-9]{4}-[A-Z0-9]{4,6}\b`
fn one_time_code(text: &str) -> Option<&str> {
    let of_code = |it: u8| it.is_ascii_uppercase() || it.is_ascii_digit();
    let of_word = |it: &u8| it.is_ascii_alphanumeric() || *it == b'_';
    let bytes = text.as_bytes();
    text.match_indices('-').find_map(|(dash, _)| {
        let start = dash.checked_sub(4)?;
        let count = bytes[dash + 1..]
            .iter()
            .take_while(|it| of_code(**it))
            .count();
        let end = dash + 1 + count;
        let alone = start.checked_sub(1).is_none_or(|it| !of_word(&bytes[it]))
            && bytes.get(end).is_none_or(|it| !of_word(it));
        let is_code =
            alone && (4..=6).contains(&count) && bytes[start..dash].iter().all(|it| of_code(*it));
        is_code.then(|| &text[start..end])
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn colours_and_links_are_taken_away_and_nothing_else() {
        let link = "\x1b]8;id=1;https://claude.ai/a\x07https://claude.ai/a\x1b]8;;\x1b\\ \x1b[1;94mX\x1b[0m";
        assert_eq!(plain(link), "https://claude.ai/a X");
        for other in ["\x1b", "\x1b[12", "\x1b]8;never ends", "a\x1b[1\x1b한"] {
            assert_eq!(plain(other), other);
        }
    }

    #[test]
    fn only_an_address_of_a_sign_in_host_is_shown() {
        let first = |text: &str| sign_in_address(text).map(str::to_owned);
        let good = "https://claude.ai/oauth/authorize?code=true&state=a";
        assert_eq!(
            first(&format!("see https://example.com/, then \"{good}\"")),
            Some(good.to_owned())
        );
        for host in SIGN_IN_HOSTS {
            let address = format!("https://{host}/x");
            assert_eq!(first(&format!("{address}\n")), Some(address.clone()));
        }
        for other in [
            "http://claude.ai/x",
            "https://claude.ai",
            "https://claude.ai.example.com/x",
            "https://example.com/?to=https://claude.ai/x",
            "https://user@claude.ai/x",
        ] {
            assert_eq!(first(other), None, "{other}");
        }
    }

    #[test]
    fn the_code_stands_alone() {
        assert_eq!(one_time_code("enter WXYZ-12345."), Some("WXYZ-12345"));
        assert_eq!(one_time_code("a-b ABCD-EFGH-IJKL"), Some("ABCD-EFGH"));
        assert_eq!(one_time_code("한ABCD-EFGH한"), Some("ABCD-EFGH"));
        for other in [
            "ABCD-123",
            "ABCD-1234567",
            "XABCD-1234",
            "_ABCD-1234",
            "ABCD-1234x",
            "abcd-1234",
            "BCD-1234",
            "한한-1234",
        ] {
            assert_eq!(one_time_code(other), None, "{other}");
        }
    }
}
