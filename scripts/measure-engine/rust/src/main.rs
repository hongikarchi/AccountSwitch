// The empty Rust program of scripts/measure-engine.mjs: it only listens on 127.0.0.1.
//
//   measure-empty                    answers "ok"
//   measure-empty <program> [args]   the same, and starts that program only when /start asks for it
//                                    and ends it on /stop
//
// It prints `listening http://127.0.0.1:<port>/` and stops when its input closes.

// A program the app starts needs no console window, and so no console host beside it.
#![windows_subsystem = "windows"]

mod listen;

use std::{
    env,
    io::{self, BufRead, BufReader, Write},
    process::{self, Child, Command, Stdio},
    thread,
};

fn main() -> io::Result<()> {
    let program: Vec<String> = env::args().skip(1).collect();
    let (listener, port) = listen::bind()?;
    thread::spawn(|| {
        let _ = io::copy(&mut io::stdin(), &mut io::sink());
        process::exit(0);
    });
    println!("listening http://127.0.0.1:{port}/");
    io::stdout().flush()?;

    let mut child: Option<Child> = None;
    listen::serve(listener, |path| match path {
        "/start" => match start(&program) {
            Ok((started, line)) => {
                child = Some(started);
                line
            }
            Err(error) => format!("failed: {error}"),
        },
        "/stop" => {
            if let Some(mut started) = child.take() {
                drop(started.stdin.take());
                let _ = started.wait();
            }
            "stopped".into()
        }
        _ => "ok".into(),
    });
    Ok(())
}

/// Starts the program and waits for the line that says where it listens.
fn start(program: &[String]) -> io::Result<(Child, String)> {
    let (file, args) = program.split_first().ok_or(io::ErrorKind::InvalidInput)?;
    let mut command = Command::new(file);
    command
        .args(args)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped());
    #[cfg(windows)]
    {
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        std::os::windows::process::CommandExt::creation_flags(&mut command, CREATE_NO_WINDOW);
    }
    let mut child = command.spawn()?;
    let output = child.stdout.as_mut().ok_or(io::ErrorKind::BrokenPipe)?;
    let mut line = String::new();
    BufReader::new(output).read_line(&mut line)?;
    Ok((child, line))
}
