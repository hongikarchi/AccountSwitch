//! The engine of AccountSwitch as the PC program starts it (SPEC 2.5): on 127.0.0.1 with a port of
//! its own, the address in one line on standard output, and an end when its input closes. The tests
//! in `tests/` ask it over HTTP like the one in `src/server` (docs/PLAN.md section 2).
//!
//! It reads no setting that only a test may give: `stand_ins` is behind a cargo feature that only
//! `npm run test:rust` builds with (ADR-052).

mod access;
mod launcher;
mod paseo;
mod programs;
mod routes;
mod running;
mod server;
#[cfg(feature = "stand-ins")]
mod stand_ins;

use std::{io, net::TcpListener, thread};

use access::Access;

fn main() -> io::Result<()> {
    #[cfg(windows)]
    running::keep_own_streams();
    let listener = TcpListener::bind("127.0.0.1:0")?;
    let access = Access::new(listener.local_addr()?.port());
    println!("AccountSwitch launch: {}", access.launch_url());
    thread::spawn(move || server::serve(&listener, access));
    // The PC program writes nothing: it holds this open for as long as the engine is to run.
    let closed = io::copy(&mut io::stdin(), &mut io::sink());
    running::end_running();
    closed.map(drop)
}
