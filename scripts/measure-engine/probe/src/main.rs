//! A PROBE (issue #389), not the product: a small engine that does what makes an engine heavy, so
//! that its memory says what a whole engine in Rust would take. Everything it shows is made up. It
//! has no login, key or account code and never asks a real service.
//!
//! It takes the place of `AccountSwitch-engine --desktop` in `scripts/measure-engine.mjs`: the same
//! folder from `ACCOUNTSWITCH_DATA`, the same line on standard output, the same end when its input
//! closes. What it leaves out is in `PLAN-rust-engine.md`.

mod app;
mod check;
mod clock;
mod data;
mod https;
#[cfg(feature = "tokio-server")]
#[path = "tokio_server.rs"]
mod server;
#[cfg(not(feature = "tokio-server"))]
#[path = "small_server.rs"]
mod server;

use std::{
    env, fs,
    io::{self, Write},
    net::TcpListener,
    path::PathBuf,
    process, thread,
    time::Duration,
};

/// Enough for every thread here; only what a thread touches is really taken.
pub const STACK: usize = 256 * 1024;

fn main() -> io::Result<()> {
    let folder = PathBuf::from(env::var_os("ACCOUNTSWITCH_DATA").expect("ACCOUNTSWITCH_DATA"));
    fs::create_dir_all(folder.join("profiles"))?;
    if env::var_os("PROBE_BARE_START").is_none() {
        check::permissions(&folder);
    }

    let listener = TcpListener::bind("127.0.0.1:0")?;
    let port = listener.local_addr()?.port();
    let app = app::App::new(folder, port);
    let url = format!("http://127.0.0.1:{port}/#{}", app.bootstrap);
    let launch = serde_json::json!({ "url": url, "pid": process::id() }).to_string();
    data::replace(&app.folder.join("launch.json"), &launch)?;

    let own = app.clone();
    start(move || loop {
        own.tick();
        thread::sleep(Duration::from_secs(60));
    });
    if let Some(service) = https::Service::from_env() {
        let own = app.clone();
        start(move || {
            thread::sleep(Duration::from_secs(1));
            loop {
                match service.usage() {
                    Ok(use_of) => own.used(use_of),
                    Err(error) => eprintln!("https: {error}"),
                }
                // As often as the engine reads the use of an account (SPEC 2.3).
                thread::sleep(Duration::from_secs(180));
            }
        });
    }
    start(|| {
        let _ = io::copy(&mut io::stdin(), &mut io::sink());
        process::exit(0);
    });

    println!("AccountSwitch launch: {url}");
    io::stdout().flush()?;
    server::serve(listener, app)
}

pub fn start(work: impl FnOnce() + Send + 'static) {
    thread::Builder::new()
        .stack_size(STACK)
        .spawn(work)
        .expect("a thread");
}
