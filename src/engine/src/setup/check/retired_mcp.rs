// Cleanup for versions before 0.3.42, shipped in v0.3.42 on 2026-12-16; remove after 2027-06-16 (PLAN 4).
//! What earlier versions put into Rhino and Blender for their MCP servers, and is still there
//! (`retired-mcp.ts`).

use regex_lite::Regex;
use serde_json::{json, Value};

use super::{is, paths::join, pc, rhino_xml, text, Pass};

/// What is there of them, and so what the clean-up takes away.
pub struct Retired {
    /// Packages of Rhino: the name and the folder of each.
    pub plugins: Vec<(&'static str, String)>,
    /// The script that started Rhino's server.
    pub launcher: Option<String>,
    /// The scripts of Blender and what Python made of them, each also as it is called in the folder of
    /// Blender's settings.
    pub scripts: Vec<(String, String)>,
    /// Rhino's settings with and without the start commands, when those are in there.
    pub settings: Option<(String, String)>,
}

impl Pass {
    pub(super) fn retired_mcp(&self) -> Value {
        let there = self.retired();
        let mut left: Vec<_> = there.plugins.iter().map(|(name, _)| *name).collect();
        left.extend(there.launcher.map(|_| "Rhino 실행기"));
        left.extend(there.scripts.first().map(|_| "Blender MCP"));
        left.extend(there.settings.map(|_| "Rhino 시작 명령"));
        if left.is_empty() {
            return is("installed");
        }
        let message = format!("{} 항목이 남아 있습니다.", left.join(" · "));
        json!({ "status": "version-mismatch", "message": message })
    }

    pub fn retired(&self) -> Retired {
        let packages = self.path("%APPDATA%\\McNeel\\Rhinoceros\\packages\\8.0");
        let plugins = ["rhinomcp", "cordyceps"].map(|name| (name, join(true, &[&packages, name])));
        // A folder per version.
        let is_version = |it: &String| it.starts_with(|first: char| first.is_ascii_digit());
        let has_versions = |(_, folder): &(_, String)| pc::folders(folder).iter().any(is_version);
        let launcher = self.path(text(&self.facts["rhinomcpLauncher"]));
        let settings = pc::text(&self.path(text(&self.facts["rhinoSettings"])));
        let tray = text(&self.facts["trayCommand"]);
        Retired {
            plugins: plugins.into_iter().filter(has_versions).collect(),
            launcher: Some(launcher).filter(|it| pc::exists(it)),
            scripts: self.retired_scripts(),
            settings: settings.and_then(|settings| {
                let without = rhino_xml::without_retired_commands(&settings, tray)?;
                Some((settings, without))
            }),
        }
    }

    fn retired_scripts(&self) -> Vec<(String, String)> {
        let blender = self.path("%APPDATA%\\Blender Foundation\\Blender");
        let is_series = Regex::new(r"^\d+\.\d+$").expect("tests try it");
        let series = pc::folders(&blender)
            .into_iter()
            .filter(|it| is_series.is_match(it));
        let scripts = [
            ("addons", "blender_mcp_addon"),
            ("startup", "accountswitch_blender_mcp"),
        ];
        let mut there = Vec::new();
        for (series, (folder, name)) in
            series.flat_map(|series| scripts.map(|it| (series.clone(), it)))
        {
            let folder = join(true, &[&series, "scripts", folder]);
            let made = join(true, &[&folder, "__pycache__"]);
            let is_made = |it: &String| {
                let rest = it
                    .strip_prefix(name)
                    .and_then(|rest| rest.strip_prefix('.'));
                rest.is_some() && it.ends_with(".pyc")
            };
            let all = pc::files(&join(true, &[&blender, &made])).into_iter();
            let all = all.filter(is_made).map(|it| join(true, &[&made, &it]));
            there.push(join(true, &[&folder, &format!("{name}.py")]));
            there.extend(all);
        }
        let with_path = there
            .into_iter()
            .map(|it| (join(true, &[&blender, &it]), it));
        with_path.filter(|(file, _)| pc::exists(file)).collect()
    }
}
