//! Puts the built page into the program: lists the files of `dist/ui` for `src/page_files.rs`. And
//! for `src/setup` what the app ships for the AI programs (`setup-content`, ADR-062) and what the
//! engine knows of the setup without asking Node (ADR-059), and the files of the fast control (SPEC 3.3),
//! which `scripts/build-control.mjs` makes.
//!
//! Without a built page the list is empty, so that a fresh checkout can be checked and tested. What is
//! built to be installed needs it, as for `scripts/build-exe.mjs`. The same goes for the files of the
//! fast control, which is for Windows alone.

use std::{
    env, fs, io,
    path::Path,
    process::{Command, Stdio},
};

fn main() -> io::Result<()> {
    let variable = |name| env::var(name).expect("cargo sets it");
    let root = Path::new(&variable("CARGO_MANIFEST_DIR")).join("../..");
    let page = root.join("dist/ui");
    println!("cargo::rerun-if-changed={}", page.display());
    let is_release = variable("PROFILE") == "release";
    let mut files = String::new();
    if page.is_dir() {
        list(&page, "", &mut files)?;
    }
    assert!(
        page.join("index.html").exists() || !is_release,
        "dist/ui/index.html is missing; run `npm run build:web` first."
    );
    let out = variable("OUT_DIR");
    let out = Path::new(&out);
    fs::write(out.join("page_files.rs"), format!("&[{files}]"))?;
    let mut content = String::new();
    list(&root.join("setup-content"), "", &mut content)?;
    fs::write(out.join("setup_content.rs"), format!("&[{content}]"))?;
    let control = match env::var("CARGO_CFG_WINDOWS") {
        Ok(_) => control_files(&root, is_release),
        Err(_) => String::new(),
    };
    fs::write(out.join("control_files.rs"), format!("&[{control}]"))?;
    fs::write(out.join("setup_facts.json"), setup_facts(&root)?)
}

/// Lists the files of the fast control that are built.
fn control_files(root: &Path, is_release: bool) -> String {
    let mut files = String::new();
    for name in [
        "control.exe",
        "Control.rhp",
        "control.py",
        "plugin.cs",
        "pipe.cs",
    ] {
        let path = root.join(".build/control").join(name);
        if path.exists() {
            println!("cargo::rerun-if-changed={}", path.display());
            files += &format!("({name:?}, include_bytes!({path:?})),\n");
        } else {
            assert!(
                !is_release,
                ".build/control/{name} is missing; run `npm run build:control` first."
            );
        }
    }
    files
}

/// The facts of the setup that are in the TypeScript, so that they stay in one place.
fn setup_facts(root: &Path) -> io::Result<Vec<u8>> {
    let script = root.join("scripts/setup-facts.mjs");
    for read in [&script, &root.join("src/core"), &root.join("setup-content")] {
        println!("cargo::rerun-if-changed={}", read.display());
    }
    let made = Command::new("node")
        .arg(&script)
        .stderr(Stdio::inherit())
        .output()?;
    assert!(
        made.status.success(),
        "scripts/setup-facts.mjs failed; it needs Node 24.15 or later."
    );
    Ok(made.stdout)
}

/// Adds every file of a folder as `("assets/a.js", include_bytes!("C:\\…\\a.js")),`.
fn list(folder: &Path, before: &str, files: &mut String) -> io::Result<()> {
    for entry in fs::read_dir(folder)? {
        let path = entry?.path();
        let own = path.file_name().unwrap_or_default().to_string_lossy();
        let name = format!("{before}{own}");
        if path.is_dir() {
            list(&path, &format!("{name}/"), files)?;
        } else {
            *files += &format!("({name:?}, include_bytes!({path:?})),\n");
        }
    }
    Ok(())
}
