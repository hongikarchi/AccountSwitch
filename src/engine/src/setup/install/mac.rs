//! The steps that only macOS has (SPEC 3.12), as `install-mac.ts`: straight from each publisher into the
//! user's own folders, with no password. Every command is one of macOS itself, by its full path.

use std::time::Duration;

use serde_json::Value;

use super::{
    files::{self, Untouchable},
    step::{clean_up, downloads_folder, judge, Call, Context, Outcome, SESSION},
};
use crate::{
    running::Cancel,
    setup::{
        check::{list, pc, text, texts, Request},
        log,
        stop::Stop,
    },
};

const TAR: &str = "/usr/bin/tar";
const HDIUTIL: &str = "/usr/bin/hdiutil";
const DITTO: &str = "/usr/bin/ditto";
const CODESIGN: &str = "/usr/bin/codesign";
const DETACH_LIMIT: Duration = Duration::from_secs(30);

const PROFILE_LEFT: &str = "터미널 설정 파일을 읽거나 쓰지 못해서 그대로 뒀습니다.";
const PROFILE_NOT_TEXT: &str = "터미널 설정 파일의 글자 형식이 달라서 그대로 뒀습니다.";

fn unexpected() -> Stop {
    let message = "받은 파일의 모양이 예상과 달라서 설치하지 않았습니다.";
    Stop::failed("ARCHIVE_UNEXPECTED", message)
}

/// What is there already is never replaced.
fn stop_if_there(target: &str) -> Result<(), Stop> {
    if !pc::exists(target) {
        return Ok(());
    }
    let message = format!(
        "{target}이(가) 이미 있어서 그대로 뒀습니다. 그것을 옮기거나 지운 뒤 다시 시도하세요."
    );
    Err(Stop::needs_user("TARGET_EXISTS", message))
}

/// Tells the files of one step apart from those of any other.
fn new_mark() -> String {
    let mut random = [0_u8; 4];
    getrandom::fill(&mut random).expect("random numbers of the system");
    random.map(|it| format!("{it:02x}")).concat()
}

/// A file or folder of a step among the downloads.
fn among_downloads(name: &str) -> String {
    let path = downloads_folder().join(name);
    path.to_string_lossy().into_owned()
}

/// The folder that a path is in.
fn folder_of(path: &str) -> &str {
    path.rsplit_once('/').map_or("", |(folder, _)| folder)
}

/// Git: Apple's own window installs it, and the user presses 설치 there.
pub fn developer_tools(context: &Context, step: &Value) -> Result<Outcome, Stop> {
    let ended = context.exec(&Call {
        program: text(&step["program"]),
        arguments: vec!["--install"],
        ..Call::default()
    })?;
    let outcome = judge(ended, &Value::Null)?;
    if outcome.failure.is_some() {
        return Ok(outcome);
    }
    let message = "화면에 뜬 창에서 '설치'를 누르세요. 설치가 끝나면 아래 줄의 도는 화살표(다시 확인)를 누르세요.";
    Ok(Outcome {
        stop: Some(Stop::needs_user("DEVELOPER_TOOLS_WINDOW", message)),
        ..Outcome::ran()
    })
}

/// `gh` and `node`: one file of the newest archive goes to its place, or the whole of it becomes the
/// target folder.
pub fn unpack_latest(context: &Context, step: &Value) -> Result<Outcome, Stop> {
    let place = &step["place"];
    let folder = place["folder"].as_str();
    let target = context.pass.path(folder.unwrap_or(text(&place["to"])));
    if folder.is_some() {
        stop_if_there(&target)?;
    }
    let latest = context.latest(&step["source"], None)?;
    let file = context.download(&latest.url)?;
    let outcome = unpack(
        context,
        &file,
        &latest.sha256,
        place["file"].as_str(),
        &target,
    );
    clean_up(&file);
    outcome
}

/// Unpacks an archive without its top folder. `wanted`: the one file of it that goes to the target.
fn unpack(
    context: &Context,
    file: &str,
    sha256: &str,
    wanted: Option<&str>,
    target: &str,
) -> Result<Outcome, Stop> {
    let mark = new_mark();
    let unpacked = match wanted {
        Some(_) => among_downloads(&format!("{}-unpack-{mark}", context.id())),
        // Beside the target that it becomes, so that the rename stays on one disk.
        None => format!("{target}.unpack-{mark}"),
    };
    let unpack = || {
        context.verify(file, sha256)?;
        files::make_folder(&unpacked)?;
        let ended = context.exec(&Call {
            program: TAR,
            arguments: vec!["-xf", file, "-C", &unpacked, "--strip-components", "1"],
            ..Call::default()
        })?;
        let outcome = judge(ended, &Value::Null)?;
        if outcome.failure.is_some() {
            return Ok(outcome);
        }
        let Some(wanted) = wanted else {
            stop_if_there(target)?;
            files::rename(&unpacked, target)?;
            return Ok(Outcome::ran());
        };
        let from = context.pass.join(&[&unpacked, wanted]);
        if !pc::exists(&from) {
            return Err(unexpected());
        }
        files::make_folder(folder_of(target))?;
        let temporary = format!("{target}.new-{mark}");
        let placed =
            files::copy(&from, &temporary).and_then(|()| files::rename(&temporary, target));
        clean_up(&temporary);
        placed?;
        Ok(Outcome::ran())
    };
    let outcome = unpack();
    clean_up(&unpacked);
    outcome
}

/// An app whose publisher states the hash of its disk image.
pub fn app(context: &Context, step: &Value) -> Result<Outcome, Stop> {
    let place = place_of(context, step)?;
    let latest = context.latest(&step["source"], None)?;
    let file = context.download(&latest.url)?;
    let image = Image {
        file: &file,
        verify: &|| context.verify(&file, &latest.sha256),
        verify_app: &|_| Ok(()),
    };
    put(context, &place, &image)
}

/// ego lite: its publisher states no hash, so the signature of the image and of the app is checked in
/// its place (ADR-031).
pub fn signed_app(context: &Context, step: &Value) -> Result<Outcome, Stop> {
    let place = place_of(context, step)?;
    let release = &context.facts["signed"][text(&step["release"])];
    let (url, requirement) = (text(&release["url"]), text(&release["requirement"]));
    log::line(&format!("{}: 최신 버전 ({url})", context.id()));
    let file = context.download(url)?;
    let image = Image {
        file: &file,
        verify: &|| verify_signature(context, &file, requirement, true),
        verify_app: &|app| match step["bundleId"].as_str() {
            Some(id) => {
                let requirement = format!("{requirement} and identifier \"{id}\"");
                verify_signature(context, app, &requirement, false)
            }
            None => Ok(()),
        },
    };
    let outcome = put(context, &place, &image)?;
    Ok(match outcome.failure {
        Some(_) => outcome,
        None => Outcome {
            note: step["note"].as_str().map(str::to_owned),
            ..outcome
        },
    })
}

/// The signature seals the whole file, so a changed byte fails it. `is_strict` is for the image only:
/// ego's own released app fails it, over Finder attributes that its publisher left in a framework
/// (measured 2026-12-14), and the image seals those bytes already.
fn verify_signature(
    context: &Context,
    path: &str,
    requirement: &str,
    is_strict: bool,
) -> Result<(), Stop> {
    let requirement = format!("-R={requirement}");
    let mut arguments = vec!["--verify"];
    arguments.extend(is_strict.then_some("--strict"));
    arguments.extend([requirement.as_str(), path]);
    let ended = context.exec(&Call {
        program: CODESIGN,
        arguments,
        ..Call::default()
    })?;
    if ended.is_ok_and(|it| it.code == Some(0)) {
        return Ok(());
    }
    let message = "내려받은 설치 파일이 만든 곳의 서명과 맞지 않아서 열지 않았습니다.";
    Err(Stop::failed("SIGNATURE_MISMATCH", message))
}

/// Where an app goes.
struct Place<'a> {
    app: &'a str,
    folder: String,
    /// The app itself, in that folder.
    target: String,
    /// It takes the place of the one that is there (SPEC 3.13).
    is_update: bool,
}

/// Before anything is downloaded.
fn place_of<'a>(context: &Context, step: &'a Value) -> Result<Place<'a>, Stop> {
    let app = text(&step["app"]);
    let is_update = context.precheck["status"] == "installed";
    let within = |folder: &str| context.pass.join(&[folder, app]);
    let folder = if is_update {
        let folders = texts(&context.item["update"]["folders"]);
        let mut folders = folders.map(|it| context.pass.path(it));
        let folder = folders.find(|folder| pc::exists(&within(folder)));
        folder.ok_or_else(unexpected)?
    } else {
        context.pass.path(text(&step["folder"]))
    };
    let target = within(&folder);
    if !is_update {
        stop_if_there(&target)?;
    }
    Ok(Place {
        app,
        folder,
        target,
        is_update,
    })
}

/// A saved disk image, and what must be right about it before anything of it is used.
struct Image<'a> {
    file: &'a str,
    verify: &'a dyn Fn() -> Result<(), Stop>,
    /// The same for the app in it, before that is copied.
    verify_app: &'a dyn Fn(&str) -> Result<(), Stop>,
}

/// An image that is attached, or that may be: a command that was ended can have done it already. It is
/// detached when this goes, whatever happened, since it would stay until the Mac restarts.
struct Attached<'a>(&'a str);

impl Drop for Attached<'_> {
    /// Past a cancel and the end of the item's time.
    fn drop(&mut self) {
        for force in [None, Some("-force")] {
            let more = force.map_or(String::new(), |it| format!(" {it}"));
            log::line(&format!("$ hdiutil detach{more}"));
            let mut arguments = vec!["detach", self.0];
            arguments.extend(force);
            let request = Request {
                program: HDIUTIL,
                arguments,
                limit: DETACH_LIMIT,
                folder: None,
                environment: &[],
            };
            let ended = pc::run_without(&[SESSION], &request, &Cancel::default());
            log::result(&ended, false, true);
            if ended.is_ok_and(|it| it.code == Some(0)) {
                return;
            }
        }
    }
}

/// Copies the app of a disk image to its place, and removes the image however that ended.
fn put(context: &Context, place: &Place, image: &Image) -> Result<Outcome, Stop> {
    let mark = new_mark();
    let mount = among_downloads(&format!("{}-mount-{mark}", context.id()));
    let temporary = format!("{}.installing-{mark}", place.target);
    let outcome = put_from(context, place, image, &mount, &temporary);
    for left in [&temporary, image.file, &mount] {
        clean_up(left);
    }
    outcome
}

fn put_from(
    context: &Context,
    place: &Place,
    image: &Image,
    mount: &str,
    temporary: &str,
) -> Result<Outcome, Stop> {
    (image.verify)()?;
    files::make_folder(mount)?;
    let _attached = Attached(mount);
    let mut arguments = vec!["attach", image.file, "-nobrowse", "-readonly"];
    arguments.extend(["-noautoopen", "-mountpoint", mount]);
    let ended = context.exec(&Call {
        program: HDIUTIL,
        arguments,
        ..Call::default()
    })?;
    let attached = judge(ended, &Value::Null)?;
    if attached.failure.is_some() {
        return Ok(attached);
    }
    let source = context.pass.join(&[mount, place.app]);
    if !pc::exists(&source) {
        return Err(unexpected());
    }
    (image.verify_app)(&source)?;
    files::make_folder(&place.folder)?;
    let ended = context.exec(&Call {
        program: DITTO,
        arguments: vec![&source, temporary],
        ..Call::default()
    })?;
    let copied = judge(ended, &Value::Null)?;
    if copied.failure.is_none() {
        swap_in(context, place, temporary)?;
    }
    Ok(copied)
}

/// Gives the copied app its name, if it is the right one and nothing has changed meanwhile.
fn swap_in(context: &Context, place: &Place, temporary: &str) -> Result<(), Stop> {
    let target = &place.target;
    let version = &context.item["check"]["version"];
    let version_of = |app: &str| context.pass.app_version(app, version);
    if !version.is_null() {
        let copied = version_of(temporary);
        let is_right = |it: String| !place.is_update || context.is_newer(&it);
        if !copied.is_some_and(is_right) {
            return Err(unexpected());
        }
    }
    context.before_installer()?;
    if !place.is_update {
        stop_if_there(target)?;
        return Ok(files::rename(temporary, target)?);
    }
    if version_of(target).as_deref() != context.precheck["foundVersion"].as_str() {
        let message = "설치 상태가 바뀌었습니다. 다시 확인하세요.";
        return Err(Stop::needs_user("APP_CHANGED", message));
    }
    let previous = format!("{target}.previous-{}", new_mark());
    files::rename(target, &previous)?;
    if let Err(error) = files::rename(temporary, target) {
        files::rename(&previous, target)?;
        return Err(error.into());
    }
    clean_up(&previous);
    Ok(())
}

/// The item that puts the folders on the PATH of new terminals.
pub fn shell_path(context: &Context, step: &Value) -> Result<Outcome, Stop> {
    let folders = texts(&step["folders"]).map(|it| context.pass.path(it));
    let is_changed = add_to_terminal_path(context, folders.collect())?;
    let note = "새로 여는 터미널부터 적용됩니다.";
    Ok(Outcome {
        note: is_changed.then(|| note.to_owned()),
        ..Outcome::ran()
    })
}

/// Puts the folder of the item's program on the PATH of a new terminal.
pub fn ensure_on_path(context: &Context) -> Result<(), Stop> {
    let mut folders = Vec::new();
    for place in list(&context.item["install"]["pathFolders"]) {
        let folder = context.pass.path(text(&place["folder"]));
        let program = text(&place["program"]);
        let is_there = context.pass.in_folder(&folder, program, None).is_some();
        if is_there && !folders.contains(&folder) {
            folders.push(folder);
        }
    }
    match folders.is_empty() {
        true => Ok(()),
        false => add_to_terminal_path(context, folders).map(drop),
    }
}

/// Adds the folders that new terminals do not find yet to our block in the profile of the shell; never
/// one twice, and nothing outside the block. Gives whether it wrote.
fn add_to_terminal_path(context: &Context, folders: Vec<String>) -> Result<bool, Stop> {
    let left_alone = |message: &str| Stop::needs_user("PROFILE_OPEN", message);
    let path = context.pass.profile().ok_or_else(|| {
        let folders = folders.join(", ");
        let message = format!("쓰시는 셸의 설정 파일을 알 수 없어서 그대로 뒀습니다. 터미널 설정에 {folders} 경로를 직접 추가하세요.");
        Stop::needs_user("SHELL_UNKNOWN", message)
    })?;
    let profile = files::read_for_edit(&path).map_err(|why| {
        left_alone(match why {
            Untouchable::Unreadable => PROFILE_LEFT,
            Untouchable::NotText => PROFILE_NOT_TEXT,
        })
    })?;
    let current = profile.as_deref().unwrap_or_default();
    let is_missing = |it: &String| !context.pass.is_on_terminal_path(it, current);
    let missing: Vec<_> = folders.into_iter().filter(is_missing).collect();
    if missing.is_empty() {
        return Ok(false);
    }
    let changed = context.pass.profile_with(current, &missing);
    let changed = changed.map_err(left_alone)?;
    let written = match profile {
        Some(_) => files::write_with_backup(&path, &changed),
        None => files::write(&path, changed.as_bytes()),
    };
    written.map_err(|_| left_alone(PROFILE_LEFT))?;
    let (missing, name) = (missing.join(", "), path.rsplit('/').next());
    let name = name.unwrap_or_default();
    log::line(&format!("터미널 경로에 추가함: {missing} ({name})"));
    Ok(true)
}

/// What a pretend Mac cannot show: real files, links and disk images.
#[cfg(all(test, target_os = "macos"))]
mod tests {
    use std::{
        fs::{self, Permissions},
        os::unix::fs::{symlink, PermissionsExt},
        path::Path,
        process::Command,
        time::Instant,
    };

    use serde_json::json;

    use super::*;
    use crate::setup::{check::Pass, computer};

    fn context<'a>(item: &'a Value, precheck: &'a Value) -> Context<'a> {
        let mut facts = computer::facts();
        let cancel = Cancel::default();
        Context {
            item,
            precheck,
            replace: false,
            is_update: false,
            pass: Pass::of(Vec::new(), &mut facts, "darwin", &cancel),
            facts: facts["install"].take(),
            cancel: cancel.clone(),
            kill: cancel,
            until: Instant::now() + Duration::from_secs(120),
        }
    }

    fn run(program: &str, arguments: &[&str]) -> String {
        let ended = Command::new(program).args(arguments).output().unwrap();
        let printed = String::from_utf8_lossy(&ended.stdout).into_owned();
        assert!(ended.status.success(), "{program} {arguments:?}: {ended:?}");
        printed
    }

    /// A program that runs, and a link to it, as in Node's archive and in the frameworks of an app.
    fn make_program(folder: &str) {
        fs::create_dir_all(format!("{folder}/bin")).unwrap();
        let program = format!("{folder}/bin/tool");
        fs::write(&program, "#!/bin/sh\necho it runs\n").unwrap();
        fs::set_permissions(&program, Permissions::from_mode(0o755)).unwrap();
        symlink("bin/tool", format!("{folder}/link")).unwrap();
    }

    fn is_whole(folder: &str) {
        let link = format!("{folder}/link");
        assert_eq!(fs::read_link(&link).unwrap().to_str(), Some("bin/tool"));
        assert_eq!(run(&link, &[]), "it runs\n");
        let marks = run("/usr/bin/xattr", &["-r", folder]);
        assert!(!marks.contains("com.apple.quarantine"), "{marks}");
    }

    fn why_not(ended: Result<Outcome, Stop>) -> String {
        ended.err().unwrap().reason.to_string()
    }

    fn count_in(folder: impl AsRef<Path>) -> usize {
        fs::read_dir(folder).unwrap().count()
    }

    /// One test, since the engine has only one data folder.
    #[test]
    fn what_is_put_in_place_is_whole_and_nothing_else_stays() {
        let folder = std::env::temp_dir().join(format!("accountswitch-mac-{}", new_mark()));
        computer::start(&folder.join("data"));
        fs::create_dir_all(downloads_folder()).unwrap();
        let parts = [
            ("unpack", unpacks as fn(&str)),
            ("image", takes_an_app),
            ("profile", keeps_the_mode_of_a_profile),
        ];
        for (name, part) in parts {
            let folder = folder.join(name);
            fs::create_dir_all(&folder).unwrap();
            part(folder.to_str().unwrap());
        }
        fs::remove_dir_all(folder).unwrap();
    }

    fn unpacks(folder: &str) {
        make_program(&format!("{folder}/from/top"));
        let archive = format!("{folder}/a.tar.gz");
        run(
            TAR,
            &["-czf", &archive, "-C", &format!("{folder}/from"), "top"],
        );
        let hash = files::hash(&archive).unwrap();
        let (item, precheck) = (json!({ "id": "unpack-test" }), json!({}));
        let context = context(&item, &precheck);
        let unpack = |wanted, target: &str| unpack(&context, &archive, &hash, wanted, target);

        let whole = format!("{folder}/whole");
        assert!(unpack(None, &whole).unwrap().ran);
        is_whole(&whole);
        assert_eq!(why_not(unpack(None, &whole)), "TARGET_EXISTS");
        let one = format!("{folder}/new/bin/tool");
        assert!(unpack(Some("bin/tool"), &one).unwrap().ran);
        assert_eq!(run(&one, &[]), "it runs\n");
        let missing = unpack(Some("bin/other"), &one);
        assert_eq!(why_not(missing), "ARCHIVE_UNEXPECTED");

        assert_eq!(count_in(downloads_folder()), 0);
        // What it was made from, the archive, and the two places.
        assert_eq!(count_in(folder), 4);
        assert_eq!(count_in(format!("{folder}/new/bin")), 1);
    }

    fn keeps_the_mode_of_a_profile(folder: &str) {
        std::env::set_var("SHELL", "/bin/zsh");
        std::env::set_var("ZDOTDIR", folder);
        let (kept, profile) = (format!("{folder}/kept"), format!("{folder}/.zshrc"));
        fs::write(&kept, "a\n").unwrap();
        fs::set_permissions(&kept, Permissions::from_mode(0o600)).unwrap();
        symlink("kept", &profile).unwrap();
        let (item, precheck) = (json!({ "id": "env" }), json!({}));
        let context = context(&item, &precheck);
        assert_eq!(context.pass.profile().as_ref(), Some(&profile));
        let added = add_to_terminal_path(&context, vec!["/opt/a-test/bin".to_owned()]);
        assert!(added.unwrap());
        assert!(fs::read_to_string(&kept)
            .unwrap()
            .contains(":/opt/a-test/bin"));
        assert_eq!(
            fs::metadata(&kept).unwrap().permissions().mode() & 0o7777,
            0o600
        );
        assert!(fs::symlink_metadata(&profile).unwrap().is_symlink());
    }

    fn takes_an_app(folder: &str) {
        make_program(&format!("{folder}/from/A Tool.app"));
        let made = format!("{folder}/made.dmg");
        let from = format!("{folder}/from");
        // Making one fails now and then on a busy Mac, where something else looks into it.
        let is_made = (0..5).any(|_| {
            let mut make = Command::new(HDIUTIL);
            make.args(["create", "-ov", "-quiet", "-srcfolder", &from, &made]);
            make.status().unwrap().success()
        });
        assert!(is_made);
        let (item, precheck) = (json!({ "id": "image-test" }), json!({}));
        let context = context(&item, &precheck);
        let put = |app: &str, verify_app: &dyn Fn(&str) -> Result<(), Stop>| {
            let file = format!("{folder}/image.dmg");
            // As a download is saved.
            files::save(&file, |take| take(&fs::read(&made).unwrap())).unwrap();
            let step = json!({ "app": app, "folder": format!("{folder}/Applications") });
            let image = Image {
                file: &file,
                verify: &|| Ok(()),
                verify_app,
            };
            let ended = put(&context, &place_of(&context, &step)?, &image);
            assert!(!pc::exists(&file));
            let attached = run(HDIUTIL, &["info"]);
            assert!(!attached.contains("image-test-mount"), "{attached}");
            assert_eq!(count_in(downloads_folder()), 0);
            ended
        };
        let missing = put("Another.app", &|_| Ok(()));
        assert_eq!(why_not(missing), "ARCHIVE_UNEXPECTED");
        let refused = put("A Tool.app", &|app| {
            assert!(pc::exists(app));
            Err(Stop::cancelled())
        });
        assert_eq!(why_not(refused), "CANCELLED");
        assert!(put("A Tool.app", &|_| Ok(())).unwrap().ran);
        is_whole(&format!("{folder}/Applications/A Tool.app"));
        assert_eq!(count_in(format!("{folder}/Applications")), 1);
    }
}
