//! The engine of AccountSwitch, started by the PC program or by hand (SPEC 2.5). The tests in
//! `tests/` ask it over HTTP like the one in `src/server` (docs/PLAN.md section 2).
//!
//! It reads no setting that only a test may give: `stand_ins` is behind a cargo feature that only
//! `npm run test:rust` builds with (ADR-052).

mod access;
mod data_folder;
mod folder_access;
mod launcher;
mod native;
mod page_files;
mod paseo;
mod programs;
mod routes;
mod running;
mod running_app;
mod server;
#[cfg(feature = "stand-ins")]
mod stand_ins;

use std::{
    env,
    error::Error,
    fs,
    io::{self, Write},
    net::TcpListener,
    path::{Path, PathBuf},
    process,
    sync::mpsc,
    thread,
    time::Duration,
};

use access::Access;

/// How long a start waits for the permissions of the data folder. Not longer: a second start finds
/// this one only once `launch.json` is written. Many files can take minutes, and what is left is done
/// while the app runs.
const PERMISSIONS: Duration = Duration::from_secs(3);

fn main() {
    let ended = start();
    if let Err(error) = &ended {
        eprintln!("{error}");
    }
    end(ended.is_err().into())
}

/// Ends the engine, and first what it still waits for.
fn end(code: i32) -> ! {
    running::end_running();
    process::exit(code)
}

/// Starts the app and serves it until it is told to end, or shows the one that already runs.
///
/// `--desktop`: under the PC program (`src/desktop`), which shows the page in its own window: no
/// browser, the address is given on standard output, and the app stops when its input closes.
fn start() -> Result<(), Box<dyn Error>> {
    #[cfg(windows)]
    native::keep_own_streams();
    let given = |option: &str| env::args_os().skip(1).any(|it| it == option);
    // What asks for these waits for an answer, not for an app that starts.
    for option in ["--setup-check", "--restore-default-login"] {
        if given(option) {
            return Err(format!("{option} is not in this engine yet").into());
        }
    }
    let desktop = given("--desktop");
    let show = |url: &str| {
        if !desktop && !given("--no-open") {
            open_in_browser(url);
        }
    };
    let directory = data_folder::data_folder()?;
    fs::create_dir_all(&directory)?;
    let launch_file = directory.join("launch.json");

    // Two servers on one folder would both renew its logins, so without an answer this one does not
    // start. The window shows the last line.
    let running = running_app::running_app(&launch_file).map_err(|error| {
        format!(
            "{error}\n이미 켜져 있는지 확인하지 못했습니다. 컴퓨터를 다시 시작한 뒤 AccountSwitch를 실행하세요."
        )
    })?;
    if let Some(url) = running {
        show(&url);
        // The PC program shows the running one instead (it does not own it).
        if desktop {
            println!("AccountSwitch attached: {url}");
        } else {
            let origin = url.split("/#").next().unwrap_or_default();
            println!("AccountSwitch is already running: {origin}");
        }
        return Ok(());
    }

    keep_to_user(&directory, &launch_file);
    // What is no whole number means a free port; one that is no port is an error.
    let port = programs::variable("ACCOUNTSWITCH_PORT")
        .and_then(|port| port.to_str()?.trim().parse::<i64>().ok())
        .unwrap_or(0);
    let listener = TcpListener::bind(("127.0.0.1", u16::try_from(port)?))?;
    let port = listener.local_addr()?.port();
    let access = Access::new(port);
    let url = access.launch_url();
    let launch = format!(r#"{{"url":"{url}","pid":{}}}"#, process::id());
    let mut file = folder_access::private_file();
    file.write(true)
        .truncate(true)
        .open(&launch_file)?
        .write_all(launch.as_bytes())?;
    native::when_told_to_end(|| end(0));
    if desktop {
        println!("AccountSwitch launch: {url}");
        thread::spawn(move || server::serve(&listener, access));
        // The PC program writes nothing: it holds this open for as long as the engine is to run.
        io::copy(&mut io::stdin(), &mut io::sink())?;
        return Ok(());
    }
    println!("AccountSwitch: http://127.0.0.1:{port}/");
    println!("Closing this window stops AccountSwitch.");
    show(&url);
    server::serve(&listener, access);
    Ok(())
}

/// Sets the permissions of the data folder, and waits a moment for it.
fn keep_to_user(directory: &Path, launch_file: &Path) {
    #[cfg(feature = "stand-ins")]
    let Some(done_file) = stand_ins::permissions_done() else {
        return;
    };
    let own = folder_access::own_paths(directory, launch_file);
    let directory = directory.to_owned();
    let (done, wait) = mpsc::channel();
    thread::spawn(move || {
        let kept = own
            .map_err(Into::into)
            .and_then(|own: Vec<PathBuf>| folder_access::keep_to_user(&directory, &own));
        if let Err(error) = kept {
            eprintln!("Permissions of the data folder: {error}");
        }
        #[cfg(feature = "stand-ins")]
        let _ = fs::write(done_file, "");
        let _ = done.send(());
    });
    let _ = wait.recv_timeout(PERMISSIONS);
}

fn open_in_browser(url: &str) {
    let (program, first) = if cfg!(windows) {
        ("rundll32.exe", Some("url.dll,FileProtocolHandler"))
    } else if cfg!(target_os = "macos") {
        ("open", None)
    } else {
        ("xdg-open", None)
    };
    let mut command = running::detached(program);
    // Without a browser the app runs all the same, and its address is on the screen.
    let _ = launcher::open_window(command.args(first).arg(url));
}
