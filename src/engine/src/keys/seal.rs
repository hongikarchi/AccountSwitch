//! How values are sealed (SPEC 8.2, ADR-057): each with AES-256-GCM under the one key of its store,
//! and that key kept for this user by the system, with DPAPI on Windows and in the login keychain on
//! a Mac. The shipped reader, `secret.mjs` of the skill `secret-store`, opens the same.

use std::{path::Path, sync::mpsc, time::Duration};

use aes_gcm::{
    aead::{Aead, KeyInit, Payload},
    Aes256Gcm,
};
use base64::{prelude::BASE64_STANDARD as BASE64, Engine};
use serde_json::{json, Value};
use zeroize::Zeroizing;

use crate::{
    native::{dpapi, Dpapi},
    running::{of_system, Run},
};

const BOUND_TO: &str = "accountswitch-secret-v1";
const ENTROPY: &[u8] = b"AccountSwitch secret store";
const SERVICE: &str = "accountswitch-secret-store";
/// By its whole path, never one found on PATH: the reader runs the same program, so the keychain
/// item it reads was written by a program it trusts and asks nothing.
const SECURITY: &str = "/usr/bin/security";
const SECURITY_LIMIT: Duration = Duration::from_secs(30);
const NONCE: usize = 12;
const TAG: usize = 16;

/// The key of a store.
pub type Key = Zeroizing<[u8; 32]>;

pub fn new_key() -> Key {
    let mut key = Key::default();
    getrandom::fill(&mut key[..]).expect("random numbers of the system");
    key
}

/// The nonce, the tag and the sealed value, as base64. It opens only for this name and field.
pub fn seal(key: &Key, name: &str, field: &str, value: &str) -> String {
    let mut nonce = [0; NONCE];
    getrandom::fill(&mut nonce).expect("random numbers of the system");
    let given = Payload {
        msg: value.as_bytes(),
        aad: &bound_to(name, field),
    };
    let sealed = cipher(key).encrypt(&nonce.into(), given);
    let sealed = sealed.expect("no value is as long as the 64 GB it can seal");
    let (body, tag) = sealed.split_at(sealed.len() - TAG);
    BASE64.encode([&nonce, tag, body].concat())
}

/// `None` when it was sealed with another key, for another name or field, or is damaged.
pub fn open(key: &Key, name: &str, field: &str, sealed: &str) -> Option<Zeroizing<Vec<u8>>> {
    let sealed = BASE64.decode(sealed).ok()?;
    let (nonce, rest) = sealed.split_first_chunk::<NONCE>()?;
    let (tag, body) = rest.split_at_checked(TAG)?;
    if body.is_empty() {
        return None;
    }
    let given = Payload {
        msg: &[body, tag].concat(),
        aad: &bound_to(name, field),
    };
    let value = cipher(key).decrypt(&(*nonce).into(), given).ok()?;
    Some(Zeroizing::new(value))
}

fn cipher(key: &Key) -> Aes256Gcm {
    Aes256Gcm::new_from_slice(&key[..]).expect("a key is 32 bytes")
}

fn bound_to(name: &str, field: &str) -> Vec<u8> {
    format!("{BOUND_TO}\0{name}\0{field}").into_bytes()
}

/// Who keeps the key of the store.
#[derive(Clone, Copy)]
pub enum Keeper {
    Dpapi,
    Keychain,
}

impl Keeper {
    /// `None` on a system where there is no store.
    pub fn of_this_computer() -> Option<Self> {
        #[cfg(feature = "stand-ins")]
        if super::stand_ins::keychain() {
            return Some(Self::Keychain);
        }
        if cfg!(target_os = "macos") {
            Some(Self::Keychain)
        } else {
            cfg!(windows).then_some(Self::Dpapi)
        }
    }

    /// Has the key kept, and gives what the file has to say of it. `before` is what it said so far.
    pub fn keep(self, key: &Key, before: &Value) -> Option<Value> {
        match self {
            Self::Dpapi => {
                let sealed = dpapi(Dpapi::Protect, &key[..], ENTROPY)?;
                Some(json!({ "protection": "dpapi-user", "sealed": BASE64.encode(&sealed[..]) }))
            }
            Self::Keychain => {
                // The same account again when there was one, so a renewed key leaves no stray item.
                let account = before["account"]
                    .as_str()
                    .filter(|it| before["protection"] == "macos-keychain" && is_hex(it, 32));
                let account = account.map_or_else(|| hex(&new_key()[..16]), str::to_owned);
                // The command is on standard input, so the key is on no command line; hex and the
                // fixed names hold nothing its reader could take for syntax.
                let key_as_hex = Zeroizing::new(hex(&key[..]));
                let add = Zeroizing::new(format!(
                    "add-generic-password -U -a {account} -s {SERVICE} -l {SERVICE} -w {}\n",
                    *key_as_hex
                ));
                security(&["-i"], &add);
                // It does not say whether that worked.
                let kept = json!({ "protection": "macos-keychain", "account": account });
                let back = self.key_of(&kept)?;
                (back == *key).then_some(kept)
            }
        }
    }

    /// The key of which the file says this; `None` when this user cannot have it on this computer.
    pub fn key_of(self, kept: &Value) -> Option<Key> {
        let text = |field: &str| kept[field].as_str();
        let key = match (self, text("protection")?) {
            (Self::Dpapi, "dpapi-user") => {
                let sealed = BASE64.decode(text("sealed")?.trim()).ok()?;
                dpapi(Dpapi::Unprotect, &sealed, ENTROPY)?
            }
            (Self::Keychain, "macos-keychain") => {
                let account = text("account")?;
                let find = ["find-generic-password", "-a", account, "-s", SERVICE, "-w"];
                let found = Zeroizing::new(security(&find, "")?);
                from_hex(found.trim())?
            }
            _ => return None,
        };
        let mut whole = Key::default();
        (key.len() == whole.len()).then(|| whole.copy_from_slice(&key))?;
        Some(whole)
    }
}

/// What `security` printed; `None` when it failed. What it says of that is dropped, never logged.
fn security(arguments: &[&str], input: &str) -> Option<String> {
    let mut command = of_system(Path::new(SECURITY));
    let (send, given) = mpsc::channel();
    let _ = send.send(input.as_bytes().to_vec());
    drop(send);
    let run = Run {
        input: Some(given),
        ..Run::within(SECURITY_LIMIT)
    };
    let ended = run.of(command.args(arguments)).ok()?;
    (ended.code == Some(0)).then_some(ended.output)
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

fn is_hex(text: &str, length: usize) -> bool {
    let digit = |it: u8| matches!(it, b'0'..=b'9' | b'a'..=b'f');
    text.len() == length && text.bytes().all(digit)
}

fn from_hex(text: &str) -> Option<Zeroizing<Vec<u8>>> {
    if !is_hex(text, 64) {
        return None;
    }
    let bytes = (0..text.len()).step_by(2);
    let bytes = bytes.map(|at| u8::from_str_radix(&text[at..at + 2], 16).ok());
    bytes.collect::<Option<Vec<_>>>().map(Zeroizing::new)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_value_opens_only_with_its_key_for_its_name_and_field() {
        let (key, other) = (new_key(), new_key());
        for value in ["x", " made \"up\" \\ $HOME 가나다 ", &"긴".repeat(4096)] {
            let sealed = seal(&key, "MY_LOGIN", "password", value);
            let opened = open(&key, "MY_LOGIN", "password", &sealed);
            assert!(opened.is_some_and(|it| *it == value.as_bytes()));
            assert!(open(&other, "MY_LOGIN", "password", &sealed).is_none());
            assert!(open(&key, "MY_LOGIN", "id", &sealed).is_none());
            assert!(open(&key, "MY_LOGIN2", "password", &sealed).is_none());
            assert_ne!(sealed, seal(&key, "MY_LOGIN", "password", value));
        }
    }

    #[test]
    fn what_is_damaged_does_not_open() {
        let key = new_key();
        let sealed = seal(&key, "MY_KEY", "value", "made up");
        let bytes = BASE64.decode(&sealed).unwrap();
        for at in 0..bytes.len() {
            let mut damaged = bytes.clone();
            damaged[at] ^= 1;
            assert!(open(&key, "MY_KEY", "value", &BASE64.encode(damaged)).is_none());
            assert!(open(&key, "MY_KEY", "value", &BASE64.encode(&bytes[..at])).is_none());
        }
        assert!(open(&key, "MY_KEY", "value", "not base64").is_none());
        // The Node engine takes a sealed value of no length for a damaged one, and never writes one.
        let empty = seal(&key, "MY_KEY", "value", "");
        assert!(open(&key, "MY_KEY", "value", &empty).is_none());
    }

    #[cfg(windows)]
    #[test]
    fn windows_keeps_a_key_for_this_user() {
        let key = new_key();
        let kept = Keeper::Dpapi.keep(&key, &Value::Null).unwrap();
        assert!(Keeper::Dpapi.key_of(&kept) == Some(key));
        assert!(Keeper::Keychain.key_of(&kept).is_none());
        let sealed = BASE64.decode(kept["sealed"].as_str().unwrap()).unwrap();
        assert!(dpapi(Dpapi::Unprotect, &sealed, b"another program").is_none());
        for sealed in [vec![], vec![7; 200], sealed[1..].to_vec()] {
            let kept = json!({ "protection": "dpapi-user", "sealed": BASE64.encode(sealed) });
            assert!(Keeper::Dpapi.key_of(&kept).is_none());
        }
    }
}
