//! The engine of AccountSwitch as the PC program starts it (SPEC 2.5): on 127.0.0.1 with a port of
//! its own, the address in one line on standard output, and an end when its input closes. The tests
//! in `tests/` ask it over HTTP like the one in `src/server` (docs/PLAN.md section 2).
//!
//! It reads no setting that only a test may give. When a later part needs a stand-in for a program
//! or an address, reading it belongs behind a cargo feature that only the tests build with.

mod access;
mod server;

use std::{io, net::TcpListener, thread};

use access::Access;

fn main() -> io::Result<()> {
    let listener = TcpListener::bind("127.0.0.1:0")?;
    let access = Access::new(listener.local_addr()?.port());
    println!("AccountSwitch launch: {}", access.launch_url());
    thread::spawn(move || server::serve(&listener, access));
    // The PC program writes nothing: it holds this open for as long as the engine is to run.
    io::copy(&mut io::stdin(), &mut io::sink())?;
    Ok(())
}
