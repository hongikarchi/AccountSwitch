//! Where the services' programs are, looked up each time, so that an install shows without a restart
//! (SPEC 8.6, 8.7).

use std::{
    env, fs,
    path::{Path, PathBuf},
    process::Command,
};

use crate::{
    programs::{app_data, home, path_folders, under, variable},
    running::hidden,
};

/// How to start a program.
pub struct Launch {
    pub program: PathBuf,
    /// The script that the program runs, when it is Node.
    pub script: Option<PathBuf>,
}

impl Launch {
    pub fn command(&self) -> Command {
        let mut command = hidden(&self.program);
        command.args(&self.script);
        command
    }
}

impl From<PathBuf> for Launch {
    fn from(program: PathBuf) -> Self {
        Self {
            program,
            script: None,
        }
    }
}

/// The program `name`: in the first of these folders that has it, else in one of PATH.
pub fn program(name: &str, folders: &[PathBuf]) -> Option<PathBuf> {
    program_but(name, folders, None)
}

/// As `program`, but never this one of PATH.
pub fn program_but(name: &str, folders: &[PathBuf], not: Option<&Path>) -> Option<PathBuf> {
    let file = format!("{name}{}", env::consts::EXE_SUFFIX);
    let on_path = path_folders()
        .into_iter()
        .map(|folder| folder.join(&file))
        .filter(|it| Some(it.as_path()) != not);
    let first = folders.iter().map(|folder| folder.join(&file));
    first.chain(on_path).find(|it| it.exists())
}

/// Where programs for everyone on this computer are installed (Windows).
pub fn program_files() -> PathBuf {
    variable("ProgramFiles").map_or_else(|| "C:\\Program Files".into(), PathBuf::from)
}

/// Where a Mac has them: the user's own folder, then Homebrew's two.
pub fn mac_folders(own: &str) -> [PathBuf; 3] {
    [
        under(home(), own),
        "/opt/homebrew/bin".into(),
        "/usr/local/bin".into(),
    ]
}

/// The folder for temporary files, by the same variables as in the Node engine: Windows itself takes
/// `TMP` first.
pub fn temporary_folder() -> PathBuf {
    let names = if cfg!(windows) {
        ["TEMP", "TMP"].as_slice()
    } else {
        &["TMPDIR", "TMP", "TEMP"]
    };
    let named = names.iter().find_map(|name| variable(name));
    match named {
        Some(folder) => folder.into(),
        None if cfg!(windows) => env::temp_dir(),
        None => "/tmp".into(),
    }
}

/// Node, where the setup wizard installs it (SPEC 3.3, 3.12), then PATH.
fn node() -> Option<PathBuf> {
    if cfg!(windows) {
        program("node", &[program_files().join("nodejs")])
    } else {
        program("node", &mac_folders(".local/node/bin"))
    }
}

/// A program that npm installed for the whole computer, run as `node <its script>`: npm's `.cmd` on
/// Windows only does the same, and the link on macOS needs a PATH that the engine may not have. The
/// script is found beside the one and behind the other.
pub fn npm_program(name: &str, script: &str) -> Option<Launch> {
    let script = under(Path::new("node_modules").join(name), script);
    let (script, beside) = if cfg!(windows) {
        let shim = format!("{name}.cmd");
        let folder = [app_data().join("npm")]
            .into_iter()
            .chain(path_folders())
            .find(|it| it.join(&shim).exists() && it.join(&script).exists())?;
        // npm's own `.cmd` takes this one first too.
        let node = Some(folder.join("node.exe")).filter(|it| it.exists());
        (folder.join(script), node)
    } else {
        let found = mac_folders(".local/bin")
            .into_iter()
            .chain(path_folders())
            .filter_map(|folder| fs::canonicalize(folder.join(name)).ok())
            .find(|it| it.ends_with(&script))?;
        (found, None)
    };
    Some(Launch {
        program: beside.or_else(node)?,
        script: Some(script),
    })
}
