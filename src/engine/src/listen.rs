//! The port of the app (SPEC 2.5).

use std::{error::Error, net::TcpListener};

/// What browsers refuse to open: <https://fetch.spec.whatwg.org/#port-blocking>
const BLOCKED_PORTS: [u16; 82] = [
    1, 7, 9, 11, 13, 15, 17, 19, 20, 21, 22, 23, 25, 37, 42, 43, 53, 69, 77, 79, 87, 95, 101, 102,
    103, 104, 109, 110, 111, 113, 115, 117, 119, 123, 135, 137, 139, 143, 161, 179, 389, 427, 465,
    512, 513, 514, 515, 526, 530, 531, 532, 540, 548, 554, 556, 563, 587, 601, 636, 989, 990, 993,
    995, 1719, 1720, 1723, 2049, 3659, 4045, 4190, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668,
    6669, 6679, 6697, 10080,
];

/// Listens on `port` of this computer; 0 is a free one that browsers open.
pub fn listen(port: u16) -> Result<TcpListener, Box<dyn Error>> {
    if BLOCKED_PORTS.contains(&port) {
        return Err(format!(
            "브라우저가 {port}번 포트를 열지 않습니다. ACCOUNTSWITCH_PORT에 다른 번호를 넣으세요."
        )
        .into());
    }
    // Held until there is another: so the system cannot give one again, and this comes to an end.
    let mut held = Vec::new();
    loop {
        #[cfg(feature = "stand-ins")]
        let port = crate::stand_ins::port(port, held.len());
        let listener = TcpListener::bind(("127.0.0.1", port))?;
        if !BLOCKED_PORTS.contains(&listener.local_addr()?.port()) {
            return Ok(listener);
        }
        held.push(listener);
    }
}
