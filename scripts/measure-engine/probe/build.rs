//! Lists the built page, the setup content and the catalog, so that the binary holds them.
//! `scripts/measure-engine.mjs` makes the catalog file and the page first.

use std::{env, fmt::Write, fs, path::Path};

fn main() {
    let root = Path::new(&env::var("CARGO_MANIFEST_DIR").unwrap()).join("../../..");
    let catalog = root.join(".build/measure-engine/catalog.json");
    let mut out = String::new();
    for (name, folder) in [("PAGE", "dist/ui"), ("CONTENT", "setup-content")] {
        let folder = root.join(folder);
        println!("cargo::rerun-if-changed={}", folder.display());
        let mut files = Vec::new();
        walk(&folder, "", &mut files);
        assert!(!files.is_empty(), "nothing in {}", folder.display());
        writeln!(out, "pub static {name}: &[(&str, &[u8])] = &[").unwrap();
        for file in files {
            let path = folder.join(&file);
            writeln!(out, "    ({file:?}, include_bytes!({path:?})),").unwrap();
        }
        writeln!(out, "];").unwrap();
    }
    println!("cargo::rerun-if-changed={}", catalog.display());
    writeln!(out, "pub static CATALOG: &str = include_str!({catalog:?});").unwrap();
    let target = Path::new(&env::var("OUT_DIR").unwrap()).join("assets.rs");
    fs::write(target, out).unwrap();
}

fn walk(folder: &Path, below: &str, files: &mut Vec<String>) {
    let mut entries: Vec<_> = fs::read_dir(folder).unwrap().map(|e| e.unwrap()).collect();
    entries.sort_by_key(|entry| entry.file_name());
    for entry in entries {
        let name = format!("{below}{}", entry.file_name().to_str().unwrap());
        if entry.file_type().unwrap().is_dir() {
            walk(&entry.path(), &format!("{name}/"), files);
        } else {
            files.push(name);
        }
    }
}
