//! Where the programs that the app works with are on this computer (SPEC 4).

use std::{
    cmp::Reverse,
    env,
    ffi::OsString,
    fs,
    path::{Path, PathBuf},
};

/// The two CLIs whose accounts the app manages.
#[derive(Clone, Copy, PartialEq)]
pub enum Provider {
    Claude,
    Codex,
}

impl Provider {
    pub const ALL: [Self; 2] = [Self::Claude, Self::Codex];

    /// As the page names it.
    pub fn id(self) -> &'static str {
        match self {
            Self::Claude => "claude-cli",
            Self::Codex => "codex-cli",
        }
    }

    /// The variables that would give the CLI an API key or another account's folder in place of the
    /// subscription login in use, in the form of `running::environment_without`.
    pub fn foreign_logins(self) -> &'static [&'static str] {
        match self {
            Self::Claude => &[
                "ANTHROPIC_",
                "CLAUDE_CODE_",
                "CLAUDE_CONFIG_DIR",
                "CLAUDE_AGENT_SDK_",
                "CLAUDE_ENV_FILE",
            ],
            Self::Codex => &[
                "OPENAI_",
                "CODEX_API_KEY",
                "CODEX_ACCESS_TOKEN",
                "CODEX_AUTH_",
                "CODEX_THREAD_ID",
                "CODEX_INTERNAL_",
                "CODEX_HOME",
                "CODEX_CONFIG_",
            ],
        }
    }

    /// The CLI's program, or `None` when it is not installed: where its installers put it, then PATH.
    pub fn program(self) -> Option<PathBuf> {
        let (name, set) = match self {
            Self::Claude => ("claude", "ACCOUNTSWITCH_CLAUDE_PATH"),
            Self::Codex => ("codex", "ACCOUNTSWITCH_CODEX_PATH"),
        };
        if let Some(program) = variable(set) {
            return Some(program.into());
        }
        let file = format!("{name}{}", env::consts::EXE_SUFFIX);
        let folders = match self {
            _ if !cfg!(windows) => vec![
                under(home(), ".local/bin"),
                "/opt/homebrew/bin".into(),
                "/usr/local/bin".into(),
            ],
            Self::Claude => vec![
                under(home(), ".local/bin"),
                under(app_data(), "npm/node_modules/@anthropic-ai/claude-code/bin"),
            ],
            // npm's own folder of the program, not its wrapper script.
            Self::Codex => vec![under(
                app_data(),
                "npm/node_modules/@openai/codex/node_modules/@openai/codex-win32-x64/vendor/\
                 x86_64-pc-windows-msvc/bin",
            )],
        };
        let there = |folder: PathBuf| Some(folder.join(&file)).filter(|file| file.exists());
        folders
            .into_iter()
            .find_map(there)
            .or_else(|| {
                let codex_app = cfg!(windows) && self == Self::Codex;
                codex_app.then(newest_codex).flatten()
            })
            .or_else(|| {
                // An entry that is no full path would mean another folder in the terminal.
                path_folders()
                    .into_iter()
                    .filter(|folder| folder.is_absolute())
                    .find_map(there)
            })
            // The Node that the wizard installs on a Mac (SPEC 3.12), with what its npm installs.
            .or_else(|| {
                let node = !cfg!(windows);
                node.then(|| under(home(), ".local/node/bin"))
                    .and_then(there)
            })
    }
}

/// The Codex app keeps each version of its CLI in a folder of its own.
fn newest_codex() -> Option<PathBuf> {
    let plain = |name: &str| {
        name.bytes()
            .all(|it| it.is_ascii_alphanumeric() || b"._-".contains(&it))
    };
    fs::read_dir(under(local_app_data(), "OpenAI/Codex/bin"))
        .ok()?
        .flatten()
        .filter(|entry| entry.file_type().is_ok_and(|it| it.is_dir()))
        .filter(|entry| entry.file_name().to_str().is_some_and(plain))
        .take(200)
        .map(|entry| entry.path().join("codex.exe"))
        .filter_map(|file| Some((fs::metadata(&file).ok()?.modified().ok()?, file)))
        .min_by_key(|(changed, _)| Reverse(*changed))
        .map(|(_, file)| file)
}

/// How to run Paseo's command line without a shell.
pub struct PaseoCli {
    pub program: PathBuf,
    /// What comes before the arguments of the command itself.
    pub before: Vec<OsString>,
    pub environment: &'static [(&'static str, &'static str)],
}

/// Makes the app's program run its command line instead of opening a window.
pub const PASEO_AS_NODE: &[(&str, &str)] = &[
    ("ELECTRON_RUN_AS_NODE", "1"),
    ("PASEO_NODE_ENV", "production"),
];

/// Paseo's command line, or `None` when Paseo is not installed.
pub fn paseo() -> Option<PaseoCli> {
    #[cfg(feature = "stand-ins")]
    if let Some(cli) = crate::stand_ins::paseo() {
        return Some(cli);
    }
    paseo_in(&paseo_folders(), Path::exists)
}

/// Where Paseo installs: `paseo` and `macApps` in `setup-manifest/values.jsonc`. A test compares.
pub fn paseo_folders() -> [PathBuf; 2] {
    if cfg!(windows) {
        let programs = variable("ProgramFiles").unwrap_or("C:\\Program Files".into());
        [
            under(local_app_data(), "Programs/Paseo"),
            under(programs.into(), "Paseo"),
        ]
    } else {
        ["/Applications".into(), under(home(), "Applications")]
    }
}

fn paseo_in(folders: &[PathBuf], exists: impl Fn(&Path) -> bool) -> Option<PaseoCli> {
    folders.iter().find_map(|folder| {
        if !cfg!(windows) {
            let program = folder.join("Paseo.app/Contents/Resources/bin/paseo");
            return exists(&program).then(|| PaseoCli {
                program,
                before: vec![],
                environment: &[],
            });
        }
        // Not `paseo.cmd`, which only does the same: a .cmd cannot take every folder's name safely.
        let program = folder.join("Paseo.exe");
        let resources = folder.join("resources");
        let runner = under(
            resources.clone(),
            "app.asar.unpacked/dist/daemon/node-entrypoint-runner.js",
        );
        (exists(&program) && exists(&runner)).then(|| PaseoCli {
            program,
            before: vec![
                "--disable-warning=DEP0040".into(),
                runner.into(),
                "node-script".into(),
                under(
                    resources,
                    "app.asar/node_modules/@getpaseo/cli/dist/index.js",
                )
                .into(),
            ],
            environment: PASEO_AS_NODE,
        })
    })
}

/// A program of Windows itself. Never found by its name, which another folder can hold too.
pub fn of_windows(program: &str) -> PathBuf {
    let windows = variable("SystemRoot").unwrap_or("C:\\Windows".into());
    PathBuf::from(windows).join("System32").join(program)
}

/// This system as Node names it.
pub fn platform() -> &'static str {
    match env::consts::OS {
        "windows" => "win32",
        "macos" => "darwin",
        other => other,
    }
}

/// The folders of PATH, in its order.
pub fn path_folders() -> Vec<PathBuf> {
    let path = variable("PATH").unwrap_or_default();
    path.to_string_lossy()
        .split(if cfg!(windows) { ';' } else { ':' })
        .filter(|folder| !folder.is_empty())
        .map(PathBuf::from)
        .collect()
}

/// A variable that is set to something.
pub fn variable(name: &str) -> Option<OsString> {
    env::var_os(name).filter(|value| !value.is_empty())
}

pub fn home() -> PathBuf {
    env::home_dir().unwrap_or_default()
}

pub fn app_data() -> PathBuf {
    variable("APPDATA").map_or_else(|| under(home(), "AppData/Roaming"), PathBuf::from)
}

pub fn local_app_data() -> PathBuf {
    variable("LOCALAPPDATA").map_or_else(|| under(home(), "AppData/Local"), PathBuf::from)
}

/// `folders` is written with `/` and joined with this system's own separator.
pub fn under(base: PathBuf, folders: &str) -> PathBuf {
    folders.split('/').fold(base, |path, name| path.join(name))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn of_two_copies_of_paseo_the_first_places_command_line_is_used() {
        let cli = paseo_in(&paseo_folders(), |_| true).unwrap();
        if !cfg!(windows) {
            let program = "/Applications/Paseo.app/Contents/Resources/bin/paseo";
            assert_eq!(cli.program, Path::new(program));
            assert!(cli.before.is_empty() && cli.environment.is_empty());
            return;
        }
        let folder = local_app_data().join("Programs\\Paseo");
        assert_eq!(cli.program, folder.join("Paseo.exe"));
        let runner = "resources\\app.asar.unpacked\\dist\\daemon\\node-entrypoint-runner.js";
        let index = "resources\\app.asar\\node_modules\\@getpaseo\\cli\\dist\\index.js";
        let before: [OsString; 4] = [
            "--disable-warning=DEP0040".into(),
            folder.join(runner).into(),
            "node-script".into(),
            folder.join(index).into(),
        ];
        assert_eq!(cli.before, before);
        assert_eq!(cli.environment, PASEO_AS_NODE);
    }
}
