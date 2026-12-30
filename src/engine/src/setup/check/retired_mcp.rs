// Cleanup for versions before 0.3.42, shipped in v0.3.42 on 2026-12-16; remove after 2027-06-16 (PLAN 4).
//! What earlier versions put into Rhino and Blender for their MCP servers, and is still there
//! (`retired-mcp.ts`).

use regex_lite::Regex;
use serde_json::{json, Value};

use super::{is, paths::join, pc, rhino_xml, text, Pass};

impl Pass {
    pub(super) fn retired_mcp(&self) -> Value {
        let mut left = Vec::new();
        let packages = self.path("%APPDATA%\\McNeel\\Rhinoceros\\packages\\8.0");
        for name in ["rhinomcp", "cordyceps"] {
            // A folder per version.
            let versions = pc::folders(&join(true, &[&packages, name]));
            if versions
                .iter()
                .any(|it| it.starts_with(|first: char| first.is_ascii_digit()))
            {
                left.push(name);
            }
        }
        if pc::exists(&self.path(text(&self.facts["rhinomcpLauncher"]))) {
            left.push("Rhino 실행기");
        }
        if self.has_retired_scripts() {
            left.push("Blender MCP");
        }
        let settings = pc::text(&self.path(text(&self.facts["rhinoSettings"])));
        let settings = settings.unwrap_or_default();
        let commands = rhino_xml::entry(&settings, "General", "StartupCommands");
        let tray = text(&self.facts["trayCommand"]);
        if commands.is_some_and(|it| rhino_xml::has_retired_command(it, tray)) {
            left.push("Rhino 시작 명령");
        }
        if left.is_empty() {
            return is("installed");
        }
        let message = format!("{} 항목이 남아 있습니다.", left.join(" · "));
        json!({ "status": "version-mismatch", "message": message })
    }

    /// The scripts in the folders of Blender's settings, and what Python made of them.
    fn has_retired_scripts(&self) -> bool {
        let blender = self.path("%APPDATA%\\Blender Foundation\\Blender");
        let is_series = Regex::new(r"^\d+\.\d+$").expect("tests try it");
        let series = pc::folders(&blender)
            .into_iter()
            .filter(|it| is_series.is_match(it));
        let scripts = [
            ("addons", "blender_mcp_addon"),
            ("startup", "accountswitch_blender_mcp"),
        ];
        series
            .flat_map(|series| scripts.map(|it| (series.clone(), it)))
            .any(|(series, (folder, name))| {
                let folder = join(true, &[&blender, &series, "scripts", folder]);
                let made = join(true, &[&folder, "__pycache__"]);
                let is_made = |it: &String| {
                    let rest = it
                        .strip_prefix(name)
                        .and_then(|rest| rest.strip_prefix('.'));
                    rest.is_some() && it.ends_with(".pyc")
                };
                let mut all = pc::files(&made).into_iter().filter(is_made);
                pc::exists(&join(true, &[&folder, &format!("{name}.py")]))
                    || all.any(|it| pc::exists(&join(true, &[&made, &it])))
            })
    }
}
