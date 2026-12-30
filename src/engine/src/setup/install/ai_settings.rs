//! The skills, the rules and the settings of the AI programs (SPEC 3.11), as `install-ai-settings.ts`
//! and `ai-settings-apply.ts`: what a press writes. `check/ai_settings.rs` plans it. What is replaced is
//! backed up first, and a target that goes wrong does not keep the others from theirs.

use std::io;

use serde_json::{json, Map, Value};

use super::{
    backups,
    content::CONTENT,
    files,
    step::{Call, Context, Outcome},
};
use crate::{
    json,
    programs::PaseoCli,
    running::Ended,
    setup::{
        check::{pc, text, Pass},
        computer, log,
        stop::Stop,
    },
    whole_file::is_missing,
};

/// In a skill folder that AccountSwitch wrote: what it wrote, by SHA-256.
pub const MANIFEST: &str = ".accountswitch-managed.json";
/// How many names a line shows.
const SHOWN: usize = 3;

/// What happens to one target.
#[derive(Clone, Copy, PartialEq)]
pub enum Action {
    Add,
    Same,
    /// Only what is missing in it is added.
    Fill,
    /// Ours, and older.
    Update,
    /// Not ours, or changed by someone: it goes to the backup first (ADR-024).
    Replace,
    Skip,
}

impl Action {
    pub fn name(self) -> &'static str {
        match self {
            Add => "add",
            Same => "same",
            Fill => "fill",
            Update => "update",
            Replace => "replace",
            Skip => "skip",
        }
    }
}
use Action::{Add, Fill, Replace, Same, Skip, Update};

/// One target of the plan.
pub struct Row {
    /// `rules:claude`, `skill:<name>`, … as in `ai-settings.ts`.
    pub id: String,
    /// Its place as the log shows it; empty for one that is left alone.
    pub target: String,
    pub action: Action,
    /// What the user is to know of it.
    pub detail: String,
    /// `None` when there is nothing to do.
    pub write: Option<Write>,
}

/// What a press writes for a target.
pub enum Write {
    File {
        path: String,
        text: String,
        /// Of a rule file: by this it is known again as ours.
        hash: Option<String>,
    },
    Skill {
        name: String,
        folder: String,
        left_over: Vec<LeftOver>,
        former: Option<Former>,
    },
    Withdraw(Former),
    /// Paseo's settings by their paths.
    Paseo(Vec<(String, Value)>),
    Plugin {
        folder: String,
        /// All of Paseo's plugins with ours among them; `None` when it knows ours already.
        register: Option<Value>,
    },
}

/// A skill that is no longer shipped, as AccountSwitch wrote it.
pub struct Former {
    pub folder: String,
    pub left_over: Vec<LeftOver>,
}

/// A file that AccountSwitch wrote and no longer ships.
pub struct LeftOver {
    /// Its path in the folder of the skill, with `/`.
    pub relative: String,
    /// Only a file that still has one of these is removed.
    pub hashes: Vec<String>,
}

impl Row {
    pub fn is_pending(&self) -> bool {
        !matches!(self.action, Same | Skip)
    }

    pub fn failure(&self) -> String {
        format!("{}을(를) 넣지 못했습니다.", self.label())
    }

    /// What the page and the log call it.
    fn label(&self) -> String {
        let label = match self.id.split_once(':') {
            Some(("rules", "claude")) => "전체 규칙",
            Some(("rules", _)) => "Codex CLI 규칙",
            Some(("agents-skill", name)) => return format!("Codex CLI 스킬 {name}"),
            Some((_, name)) => return format!("스킬 {name}"),
            None if self.id == "settings" => "Claude 설정",
            None if self.id == "paseo" => "Paseo 설정",
            None => "Paseo 플러그인",
        };
        label.to_owned()
    }
}

/// What these rows are about to do, or did, in the words of the page. A list of new things has no names,
/// and before the press only what was found changed has them.
pub fn said(rows: &[&Row], is_done: bool) -> String {
    let of = |action| rows.iter().filter(move |row| row.action == action);
    let doing = [
        ("새로 넣기", Add, false),
        ("채워 넣기", Fill, is_done),
        ("새 버전", Update, is_done),
    ];
    let doing = doing.map(|(words, action, has_names)| {
        let count = of(action).count();
        let names = if has_names {
            format!("({})", names(of(action)))
        } else {
            String::new()
        };
        (count > 0).then(|| format!("{words} {count}개{names}"))
    });
    let doing: Vec<_> = doing.into_iter().flatten().collect();
    let mut sentences = Vec::new();
    if !doing.is_empty() {
        sentences.push(format!("{}.", doing.join(" · ")));
    }
    let changed = of(Replace).count();
    if changed > 0 {
        let names = names(of(Replace));
        let verb = if is_done {
            "바꿨습니다"
        } else {
            "바꿉니다"
        };
        sentences.push(format!(
            "고쳐져 있거나 따로 있던 {changed}개({names})는 백업한 뒤 새 버전으로 {verb}."
        ));
    }
    let details = rows.iter().map(|row| row.detail.clone());
    sentences.extend(details.filter(|it| !it.is_empty()));
    sentences.join(" ")
}

fn names<'a>(rows: impl Iterator<Item = &'a &'a Row>) -> String {
    let labels: Vec<_> = rows.map(|row| row.label()).collect();
    let shown = labels[..labels.len().min(SHOWN)].join(", ");
    match labels.len().saturating_sub(SHOWN) {
        0 => shown,
        more => format!("{shown} 외 {more}개"),
    }
}

/// What is remembered between presses, in `ai-settings.json` of AccountSwitch's own folder.
#[derive(Clone, Default)]
pub struct Choices {
    /// The rule files that AccountSwitch wrote, as the hash of each.
    pub written: Map<String, Value>,
    /// While the switch for waiting questions is on: the lists that it made in Claude Code's settings.
    pub news_made: Option<Value>,
    /// The user turned the notice about a short account off, so a press does not add it again.
    pub is_notice_off: bool,
    /// The hook that speaks after a clone was put in once, so one that the user took out stays out.
    pub has_clone_hint: bool,
}

impl Choices {
    pub const FILE: &str = "ai-settings.json";

    /// What cannot be read is nothing chosen.
    pub fn of(saved: Option<Vec<u8>>) -> Self {
        let saved = saved.and_then(|it| json::parse(&it).ok());
        let mut saved = saved.unwrap_or_default();
        let mut written = Map::new();
        if let Some(Value::Object(it)) = saved.get_mut("written").map(Value::take) {
            written = it;
            written.retain(|_, hash| hash.is_string());
        }
        Self {
            written,
            news_made: saved.get("newsMade").filter(|it| it.is_array()).cloned(),
            is_notice_off: saved["lowUsageNotice"] == false,
            has_clone_hint: saved["cloneHint"] == true,
        }
    }

    fn path() -> String {
        let path = computer::data_folder().join(Self::FILE);
        path.to_string_lossy().into_owned()
    }

    /// As it is now. A file that is there and cannot be read is an error: to write over it would lose it.
    pub fn saved() -> io::Result<Self> {
        files::read(&Self::path()).map(Self::of)
    }

    pub fn save(&self) -> io::Result<()> {
        files::write(&Self::path(), self.text().as_bytes())
    }

    pub fn text(&self) -> String {
        let mut saved = json!({ "version": 1, "written": self.written });
        if let Some(made) = &self.news_made {
            saved["newsMade"] = made.clone();
        }
        if self.is_notice_off {
            saved["lowUsageNotice"] = false.into();
        }
        if self.has_clone_hint {
            saved["cloneHint"] = true.into();
        }
        json::pretty(&saved) + "\n"
    }
}

pub fn apply(context: &Context) -> Result<Outcome, Stop> {
    let pass = &context.pass;
    let mut choices = Choices::saved()?;
    let rows = pass.plan_ai_settings(&choices, |cli, arguments| run(context, cli, arguments))?;
    if !rows.iter().any(Row::is_pending) {
        return Ok(Outcome::ran());
    }
    let written = write_rows(context, rows.iter(), &mut choices, log::line);
    let settings = files::read(&pass.join(&[&pass.home, ".claude", "settings.json"]))?;
    let hint = computer::facts()["switches"]["cloneHint"]["script"].take();
    let hint = text(&hint).rsplit('/').next().unwrap_or_default();
    // From now on that hook is the user's to take out (ADR-050).
    choices.has_clone_hint |=
        settings.is_some_and(|it| String::from_utf8_lossy(&it).contains(hint));
    choices.save()?;
    if !written.failed.is_empty() {
        let failed: Vec<_> = written.failed.iter().map(|row| row.failure()).collect();
        return Ok(Outcome {
            failure: Some(Stop::failed("AI_SETTINGS_FAILED", failed.join(" "))),
            ..Outcome::ran()
        });
    }
    backups::remove_old(pass, "ai-settings", &written.backup);
    let mut note = said(&written.done, true);
    if written.is_backed_up {
        note += &format!(" 백업은 {} 에 있습니다.", pass.show(&written.backup));
    }
    Ok(Outcome {
        note: Some(note),
        ..Outcome::ran()
    })
}

/// What came of the rows that were to be written.
pub struct Written<'a> {
    pub done: Vec<&'a Row>,
    pub failed: Vec<&'a Row>,
    /// The folder for what was replaced, and whether something was.
    pub backup: String,
    pub is_backed_up: bool,
}

/// Writes what these rows have to be written, and puts the hashes of the rule files among the choices,
/// which it does not save.
pub fn write_rows<'a>(
    context: &Context,
    rows: impl Iterator<Item = &'a Row>,
    choices: &mut Choices,
    log: fn(&str),
) -> Written<'a> {
    let mut writer = Writer {
        context,
        log,
        paseo: pc::paseo(),
        backup: backups::folder_of(&context.pass, "ai-settings"),
        is_backed_up: false,
    };
    let (mut done, mut failed) = (Vec::new(), Vec::new());
    for row in rows {
        let Some(write) = &row.write else { continue };
        if let Err(stop) = writer.write(write) {
            let why = stop.unexpected.unwrap_or(stop.message);
            log(&format!("{} {why}", row.failure()));
            failed.push(row);
            continue;
        }
        if let Write::File {
            hash: Some(hash), ..
        } = write
        {
            choices.written.insert(row.id.clone(), hash.as_str().into());
        }
        let (label, action) = (row.label(), row.action.name());
        log(&format!("{label}: {action} ({})", row.target));
        done.push(row);
    }
    Written {
        done,
        failed,
        backup: writer.backup,
        is_backed_up: writer.is_backed_up,
    }
}

/// Paseo's command line. What it prints does not go into the log.
fn run(context: &Context, cli: &PaseoCli, arguments: &[&str]) -> Result<io::Result<Ended>, Stop> {
    let before: Vec<_> = cli.before.iter().map(|it| it.to_string_lossy()).collect();
    let before = before.iter().map(|it| it.as_ref());
    context.exec(&Call {
        program: &cli.program.to_string_lossy(),
        arguments: before.chain(arguments.iter().copied()).collect(),
        environment: cli.environment,
        quiet: true,
        ..Call::default()
    })
}

/// The bytes of a file that the app ships, by its path in `setup-content/`.
fn shipped(path: &str) -> &'static [u8] {
    let found = CONTENT.iter().find(|(it, _)| *it == path);
    found.expect("the facts name what is shipped").1
}

struct Writer<'a> {
    context: &'a Context<'a>,
    log: fn(&str),
    paseo: Option<PaseoCli>,
    /// The folder for what this run replaces.
    backup: String,
    is_backed_up: bool,
}

impl<'a> Writer<'a> {
    fn pass(&self) -> &'a Pass {
        &self.context.pass
    }

    fn write(&mut self, write: &Write) -> Result<(), Stop> {
        let pass = self.pass();
        let ai = &pass.facts["ai"];
        match write {
            Write::File { path, text, .. } => {
                self.back_up(path)?;
                files::write(path, text.as_bytes())?;
            }
            Write::Skill {
                name,
                folder,
                left_over,
                former,
            } => {
                self.back_up_folder(folder)?;
                if let Some(former) = former {
                    self.back_up_folder(&former.folder)?;
                }
                let files = &ai["skills"][name];
                for (relative, _) in files.as_object().into_iter().flatten() {
                    let content = shipped(&format!("claude/skills/{name}/{relative}"));
                    files::write(&pass.join(&[folder, relative]), content)?;
                }
                // Before the manifest, so one that fails is still named there and tried again.
                self.remove(folder, left_over)?;
                let manifest = json!({ "version": 1, "files": files });
                let manifest = json::pretty(&manifest) + "\n";
                files::write(&pass.join(&[folder, MANIFEST]), manifest.as_bytes())?;
                if let Some(former) = former {
                    self.withdraw(former)?;
                }
            }
            Write::Withdraw(former) => {
                self.back_up_folder(&former.folder)?;
                self.withdraw(former)?;
            }
            Write::Paseo(values) => {
                self.back_up(&pass.join(&[&pass.paseo_folder(), "config.json"]))?;
                for (path, value) in values {
                    self.set_paseo(path, value)?;
                }
                // One that is not running reads the file when it starts.
                if !self.tell_paseo(&["reload"])? {
                    (self.log)("Paseo가 켜져 있지 않아서 다음에 켤 때 적용됩니다.");
                }
            }
            Write::Plugin { folder, register } => {
                let name = text(&ai["plugin"]);
                for (relative, _) in ai["pluginFiles"].as_object().into_iter().flatten() {
                    let path = pass.join(&[folder, relative]);
                    self.back_up(&path)?;
                    let content = shipped(&format!("paseo/plugins/{name}/{relative}"));
                    files::write(&path, content)?;
                }
                let is_told = match register {
                    Some(_) => self.tell_paseo(&["plugin", "install", folder])?,
                    None => self.tell_paseo(&["plugin", "reload", name])?,
                };
                // Paseo is closed, or its plugins are off: it reads the files when it starts.
                if !is_told {
                    (self.log)("Paseo 플러그인은 Paseo를 다음에 켤 때 적용됩니다.");
                    if let Some(plugins) = register {
                        self.set_paseo("plugins", plugins)?;
                    }
                }
            }
        }
        Ok(())
    }

    /// Whether Paseo did it.
    fn tell_paseo(&self, arguments: &[&str]) -> Result<bool, Stop> {
        let Some(cli) = &self.paseo else {
            return Ok(false);
        };
        let ended = run(self.context, cli, arguments)?;
        Ok(ended.is_ok_and(|it| it.code == Some(0)))
    }

    fn set_paseo(&self, path: &str, value: &Value) -> Result<(), Stop> {
        let value = json::compact(value);
        match self.tell_paseo(&["daemon", "config", "set", path, &value])? {
            true => Ok(()),
            false => Err(Stop::unexpected(format!("paseo daemon config set {path}"))),
        }
    }

    /// Keeps a file, when it is there.
    fn back_up(&mut self, path: &str) -> io::Result<()> {
        if let Some(bytes) = files::read(path)? {
            let kept = self.pass().join(&[&self.backup, &self.kept_name(path)]);
            files::write(&kept, &bytes)?;
            self.is_backed_up = true;
        }
        Ok(())
    }

    /// Keeps every file of a folder, also the user's own.
    fn back_up_folder(&mut self, folder: &str) -> io::Result<()> {
        for name in pc::files(folder) {
            self.back_up(&self.pass().join(&[folder, &name]))?;
        }
        for name in pc::folders(folder) {
            self.back_up_folder(&self.pass().join(&[folder, &name]))?;
        }
        Ok(())
    }

    /// Where a file goes within the backup: `claude/…`, `codex/…`, `agents/…` or `paseo/…`.
    fn kept_name(&self, path: &str) -> String {
        if let Some(inside) = path.strip_prefix(&self.pass().paseo_folder()) {
            return self.pass().join(&["paseo", inside]);
        }
        let inside = path.get(self.pass().home.len()..).unwrap_or_default();
        let inside = inside.trim_start_matches(['\\', '/']);
        inside.strip_prefix('.').unwrap_or(inside).to_owned()
    }

    fn withdraw(&self, former: &Former) -> Result<(), Stop> {
        self.remove(&former.folder, &former.left_over)?;
        files::remove_empty_folder(&former.folder);
        Ok(())
    }

    /// Removes files that are no longer shipped, and the folders that this leaves empty, but never the
    /// folder of the skill.
    fn remove(&self, folder: &str, left_over: &[LeftOver]) -> Result<(), Stop> {
        for LeftOver { relative, hashes } in left_over {
            let path = self.pass().join(&[folder, relative]);
            // Read again: someone may have changed it since the plan.
            match files::hash(&path) {
                Err(error) if is_missing(&error) => continue,
                Err(error) => return Err(error.into()),
                Ok(hash) if !hashes.contains(&hash) => continue,
                Ok(_) => files::remove(&path)?,
            }
            (self.log)(&format!("지움: {}", self.pass().show(&path)));
            let mut above = relative.as_str();
            while let Some((parent, _)) = above.rsplit_once('/') {
                files::remove_empty_folder(&self.pass().join(&[folder, parent]));
                above = parent;
            }
        }
        Ok(())
    }
}
