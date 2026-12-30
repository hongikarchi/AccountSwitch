//! The step that has npm install a program. `npm.cmd` needs a shell, so npm runs as what it is: a script
//! of the Node that is on this computer now.

use serde_json::Value;

use super::step::{judge, Call, Context, Outcome};
use crate::setup::{
    check::{pc, text},
    stop::Stop,
};

pub fn install(context: &Context, step: &Value) -> Result<Outcome, Stop> {
    let pass = &context.pass;
    let system = if pass.windows { "win32" } else { "darwin" };
    let node = pass.find("node", &context.facts["nodeFolders"][system], None);
    // Windows keeps npm next to node.exe; elsewhere it is in `lib`, beside the `bin` that holds node.
    let script = node.as_ref().map(|node| {
        let folder: &[&str] = if pass.windows {
            &["..", "node_modules"]
        } else {
            &["..", "..", "lib", "node_modules"]
        };
        let npm = ["npm", "bin", "npm-cli.js"];
        pass.join(&[&[node.file.as_str()], folder, &npm].concat())
    });
    let (Some(node), Some(script)) = (node, script.filter(|it| pc::exists(it))) else {
        let message = "Node.js를 찾지 못했습니다. 먼저 설치하세요.";
        return Err(Stop::failed("NODE_MISSING", message));
    };
    let prefix = step["prefix"].as_str().map(|it| pass.path(it));
    let mut arguments = vec![script.as_str(), "install", "-g"];
    if let Some(prefix) = &prefix {
        arguments.extend(["--prefix", prefix]);
    }
    arguments.extend([text(&step["package"]), "--no-audit", "--no-fund"]);
    let ended = context.exec(&Call {
        program: &node.file,
        arguments,
        ..Call::default()
    })?;
    judge(ended, &Value::Null)
}
