//! Puts the built page into the program: lists the files of `dist/ui` for `src/page_files.rs`. And
//! for `src/setup` what the app ships for the AI programs (`setup-content`, ADR-062), the facts of the
//! setup (`setup-manifest`, ADR-063), and the files of the fast control (SPEC 3.3), which
//! `scripts/build-control.mjs` makes.
//!
//! Without a built page the list is empty, so that a fresh checkout can be checked and tested. What is
//! built to be installed needs it, as for `scripts/build-exe.mjs`. The same goes for the files of the
//! fast control, which is for Windows alone.

use std::{
    env, fs, io,
    path::{Path, PathBuf},
};

use serde_json::{json, Map, Value};
use sha2::{Digest, Sha256};

fn main() -> io::Result<()> {
    let variable = |name| env::var(name).expect("cargo sets it");
    let root = Path::new(&variable("CARGO_MANIFEST_DIR")).join("../..");
    let page = root.join("dist/ui");
    println!("cargo::rerun-if-changed={}", page.display());
    let is_release = variable("PROFILE") == "release";
    let mut files = String::new();
    if page.is_dir() {
        list(&page, &mut files)?;
    }
    assert!(
        page.join("index.html").exists() || !is_release,
        "dist/ui/index.html is missing; run `npm run build:web` first."
    );
    let out = variable("OUT_DIR");
    let out = Path::new(&out);
    fs::write(out.join("page_files.rs"), format!("&[{files}]"))?;
    let mut content = String::new();
    let shipped = root.join("setup-content");
    println!("cargo::rerun-if-changed={}", shipped.display());
    list(&shipped, &mut content)?;
    fs::write(out.join("setup_content.rs"), format!("&[{content}]"))?;
    let control = match env::var("CARGO_CFG_WINDOWS") {
        Ok(_) => control_files(&root, is_release),
        Err(_) => String::new(),
    };
    fs::write(out.join("control_files.rs"), format!("&[{control}]"))?;
    let facts = setup_facts(&root)?.to_string();
    fs::write(out.join("setup_facts.json"), facts)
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

/// The facts of the setup, as `src/setup` takes them: the files of `setup-manifest/`, whose README says
/// how they are written, and what a check needs to know of `setup-content/`.
fn setup_facts(root: &Path) -> io::Result<Value> {
    let manifest = Manifest::read(root.join("setup-manifest"))?;
    let catalog = manifest.part("catalog")?;
    let mut switches = manifest.part("switches")?;
    for switch in switches.as_object_mut().expect("an object").values_mut() {
        let hooks = switch["hooks"].as_array().expect("a list");
        switch["events"] = hooks.iter().map(|hook| hook["event"].clone()).collect();
    }
    let mut check = manifest.part("check")?;
    let content = content_facts(&root.join("setup-content"), &check["ai"]["plugin"])?;
    check["ai"]
        .as_object_mut()
        .expect("an object")
        .extend(content);
    Ok(json!({
        "catalogs": {
            "win32": catalog_for("win32", &catalog),
            "darwin": catalog_for("darwin", &catalog),
            "other": catalog_for("other", &catalog),
        },
        "macFolders": manifest.values["macFolders"],
        "switches": switches,
        "check": check,
        "install": manifest.part("install")?,
    }))
}

/// The folder `setup-manifest/`, and the values that its files name.
struct Manifest {
    folder: PathBuf,
    values: Value,
}

impl Manifest {
    fn read(folder: PathBuf) -> io::Result<Self> {
        println!("cargo::rerun-if-changed={}", folder.display());
        let mut manifest = Manifest {
            folder,
            values: json!({}),
        };
        manifest.values["pins"] = manifest.file("pins")?;
        // One by one: a value may take those above it.
        for (name, value) in manifest.file("values")?.as_object().expect("an object") {
            manifest.values[name] = manifest.filled(value);
        }
        Ok(manifest)
    }

    /// A file of the folder, with the values in it.
    fn part(&self, name: &str) -> io::Result<Value> {
        Ok(self.filled(&self.file(name)?))
    }

    /// JSON with whole lines of comments.
    fn file(&self, name: &str) -> io::Result<Value> {
        let path = self.folder.join(name).with_extension("jsonc");
        let text = fs::read_to_string(&path)?;
        let is_comment = |line: &str| line.trim_start().starts_with("//");
        // An empty line in its place, so that an error names the right one.
        let lines = text
            .lines()
            .map(|line| if is_comment(line) { "" } else { line });
        let json = lines.collect::<Vec<_>>().join("\n");
        let read = serde_json::from_str(&json);
        Ok(read.unwrap_or_else(|error| panic!("{}: {error}", path.display())))
    }

    /// With the values in the place of their names. A text that is only a name becomes the value, and
    /// in a list the entries of a value that is one.
    fn filled(&self, value: &Value) -> Value {
        match value {
            Value::String(text) => self.filled_text(text),
            Value::Array(list) => {
                let entries = list.iter().flat_map(|entry| match self.filled(entry) {
                    Value::Array(entries) if entry.is_string() => entries,
                    entry => vec![entry],
                });
                entries.collect()
            }
            Value::Object(object) => {
                let filled = object
                    .iter()
                    .map(|(key, value)| (key.clone(), self.filled(value)));
                Value::Object(filled.collect())
            }
            other => other.clone(),
        }
    }

    fn filled_text(&self, text: &str) -> Value {
        let mut parts = text.split('{');
        let mut filled = parts.next().unwrap_or_default().to_owned();
        for part in parts {
            let (name, rest) = part.split_once('}').expect("a { has its }");
            let value = self.named(name);
            if text.len() == name.len() + 2 {
                return value;
            }
            filled += value.as_str().expect("within a text only a text");
            filled += rest;
        }
        filled.into()
    }

    /// `git.user`: a value within a value. `scripts/x.ps1`: the text of a file.
    fn named(&self, name: &str) -> Value {
        if name.contains('/') {
            return self.script(name).into();
        }
        let found = name
            .split('.')
            .try_fold(&self.values, |of, key| of.get(key));
        let found = found.unwrap_or_else(|| panic!("setup-manifest has no value {name}"));
        found.clone()
    }

    /// Without its lines of comments. PowerShell takes a script as one line of its command.
    fn script(&self, name: &str) -> String {
        let text = fs::read_to_string(self.folder.join(name));
        let text = text.unwrap_or_else(|error| panic!("setup-manifest/{name}: {error}"));
        let is_code = |line: &&str| !line.trim_start().starts_with('#');
        let lines = text.lines().filter(is_code);
        if name.ends_with(".ps1") {
            return lines.map(str::trim).collect();
        }
        lines.collect::<Vec<_>>().join("\n")
    }
}

/// The items of one system, and the groups that have one.
fn catalog_for(platform: &str, catalog: &Value) -> Value {
    let items = catalog["items"].as_array().expect("a list");
    let own = items.iter().filter_map(|item| {
        let mut item = item.as_object().expect("an object").clone();
        let mac = item.shift_remove("mac");
        if platform == "darwin" {
            // Only a Mac's own steps update it.
            item.shift_remove("update");
            if let Some(Value::Object(mac)) = mac {
                item.extend(mac);
                item.insert("platforms".into(), json!(["win32", "darwin"]));
            }
        }
        let windows = json!(["win32"]);
        let platforms = item.get("platforms").unwrap_or(&windows).as_array();
        let is_own = platforms.expect("a list").iter().any(|own| own == platform);
        is_own.then_some(Value::Object(item))
    });
    let own: Vec<_> = own.collect();
    let groups = catalog["groups"].as_array().expect("a list").iter();
    let groups = groups.filter(|group| own.iter().any(|item| item["group"] == group["id"]));
    json!({ "groups": groups.collect::<Vec<_>>(), "items": own })
}

/// What a check compares with. Of the skills and of the plugin only the hashes: it compares files.
fn content_facts(content: &Path, plugin: &Value) -> io::Result<Map<String, Value>> {
    let text = |name: &str| fs::read_to_string(content.join(name));
    let mut skills = Map::new();
    for skill in entries(&content.join("claude/skills"))? {
        let name = skill.file_name().unwrap_or_default().to_string_lossy();
        skills.insert(name.into(), hashes(&skill)?);
    }
    let plugin = Path::new("paseo/plugins").join(plugin.as_str().expect("a text"));
    Ok(Map::from_iter([
        ("rules".into(), text("claude/CLAUDE.md")?.into()),
        (
            "settings".into(),
            serde_json::from_str(&text("claude/settings.json")?)?,
        ),
        (
            "paseo".into(),
            serde_json::from_str(&text("paseo/config.json")?)?,
        ),
        ("skills".into(), skills.into()),
        ("pluginFiles".into(), hashes(&content.join(plugin))?),
    ]))
}

/// The SHA-256 of every file of a folder, by its path in there.
fn hashes(folder: &Path) -> io::Result<Value> {
    let mut hashes = Map::new();
    for (name, path) in files(folder, "")? {
        let hash = Sha256::digest(fs::read(path)?);
        let hash: String = hash.iter().map(|byte| format!("{byte:02x}")).collect();
        hashes.insert(name, hash.into());
    }
    Ok(hashes.into())
}

/// Adds every file of a folder as `("assets/a.js", include_bytes!("C:\\…\\a.js")),`.
fn list(folder: &Path, list: &mut String) -> io::Result<()> {
    for (name, path) in files(folder, "")? {
        *list += &format!("({name:?}, include_bytes!({path:?})),\n");
    }
    Ok(())
}

/// Every file of a folder with its path in there, such as `assets/a.js`.
fn files(folder: &Path, before: &str) -> io::Result<Vec<(String, PathBuf)>> {
    let mut found = vec![];
    for path in entries(folder)? {
        let own = path.file_name().unwrap_or_default().to_string_lossy();
        let name = format!("{before}{own}");
        if path.is_dir() {
            found.extend(files(&path, &format!("{name}/"))?);
        } else {
            found.push((name, path));
        }
    }
    Ok(found)
}

/// What is in a folder, in an order that stays: Windows gives one, the others do not.
fn entries(folder: &Path) -> io::Result<Vec<PathBuf>> {
    let entries = fs::read_dir(folder)?.map(|entry| Ok(entry?.path()));
    let mut entries = entries.collect::<io::Result<Vec<_>>>()?;
    if !cfg!(windows) {
        entries.sort();
    }
    Ok(entries)
}
