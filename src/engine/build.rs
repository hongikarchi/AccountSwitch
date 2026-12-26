//! Puts the built page into the program: lists the files of `dist/ui` for `src/page_files.rs`.
//!
//! Without a built page the list is empty, so that a fresh checkout can be checked and tested. What is
//! built to be installed needs it, as for `scripts/build-exe.mjs`.

use std::{env, fs, io, path::Path};

fn main() -> io::Result<()> {
    let variable = |name| env::var(name).expect("cargo sets it");
    let page = Path::new(&variable("CARGO_MANIFEST_DIR")).join("../../dist/ui");
    println!("cargo::rerun-if-changed={}", page.display());
    let mut files = String::new();
    if page.is_dir() {
        list(&page, "", &mut files)?;
    }
    assert!(
        page.join("index.html").exists() || variable("PROFILE") != "release",
        "dist/ui/index.html is missing; run `npm run build:web` first."
    );
    let out = Path::new(&variable("OUT_DIR")).join("page_files.rs");
    fs::write(out, format!("&[{files}]"))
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
