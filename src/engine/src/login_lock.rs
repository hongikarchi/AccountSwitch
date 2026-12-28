//! Nothing else in this engine changes the login of a service now (SPEC 3.7, ADR-055): a switch reads
//! a login and moves it, and a renewal that saved new tokens in between would be lost. For Claude
//! Code also the setup, whose commands write `~/.claude.json`. The locks that Claude Code itself
//! takes are files, and not here.

use std::{
    collections::VecDeque,
    sync::{Condvar, Mutex},
};

use crate::{
    programs::Provider,
    running::{Cancel, LOOK_AGAIN},
};

/// Who has the login of a service, and after it who waits for it, in the order they came.
struct Lines {
    came: u64,
    of_each: [VecDeque<u64>; 2],
}

static LINES: Mutex<Lines> = Mutex::new(Lines {
    came: 0,
    of_each: [VecDeque::new(), VecDeque::new()],
});
static MOVED: Condvar = Condvar::new();

/// The login is its holder's until this is dropped, on whichever thread. Whoever holds one and asks
/// for the same again waits for itself.
#[must_use]
pub struct LoginLock {
    provider: Provider,
    number: u64,
}

/// Waits for its turn, however long that takes.
pub fn hold(provider: Provider) -> LoginLock {
    hold_unless(provider, &Cancel::default()).expect("nobody can cancel it")
}

/// As `hold`; `None` when it was cancelled before its turn came.
pub fn hold_unless(provider: Provider, cancel: &Cancel) -> Option<LoginLock> {
    let mut lines = LINES.lock().unwrap();
    lines.came += 1;
    let number = lines.came;
    let line = provider as usize;
    lines.of_each[line].push_back(number);
    while lines.of_each[line].front() != Some(&number) && !cancel.is_cancelled() {
        lines = MOVED.wait_timeout(lines, LOOK_AGAIN).unwrap().0;
    }
    drop(lines);
    let lock = LoginLock { provider, number };
    // Dropped when it is not wanted any more, it leaves the line.
    (!cancel.is_cancelled()).then_some(lock)
}

impl Drop for LoginLock {
    fn drop(&mut self) {
        let mut lines = LINES.lock().unwrap();
        lines.of_each[self.provider as usize].retain(|it| *it != self.number);
        MOVED.notify_all();
    }
}

#[cfg(test)]
mod tests {
    use std::{panic, sync::mpsc, thread, time::Duration};

    use super::*;

    fn waiting(provider: Provider) -> usize {
        LINES.lock().unwrap().of_each[provider as usize].len()
    }

    /// One test, because the lock is one for the whole program.
    #[test]
    fn one_at_a_time_in_the_order_they_came() {
        let (say, said) = mpsc::channel();
        let first = hold(Provider::Claude);
        let threads: Vec<_> = (0..5)
            .map(|number| {
                let say = say.clone();
                let thread = thread::spawn(move || {
                    let _lock = hold(Provider::Claude);
                    say.send(number).unwrap();
                    thread::sleep(Duration::from_millis(5));
                    say.send(number).unwrap();
                });
                while waiting(Provider::Claude) < number + 2 {
                    thread::yield_now();
                }
                thread
            })
            .collect();
        // The other service has a lock of its own.
        drop(hold(Provider::Codex));

        // Who gives up leaves the others their places, and one that was cancelled before never gets it.
        let cancel = Cancel::default();
        let gives_up = thread::spawn({
            let cancel = cancel.clone();
            move || hold_unless(Provider::Claude, &cancel).is_none()
        });
        while waiting(Provider::Claude) < 7 {
            thread::yield_now();
        }
        cancel.cancel();
        assert!(gives_up.join().unwrap());
        assert_eq!(waiting(Provider::Claude), 6);
        assert!(hold_unless(Provider::Codex, &cancel).is_none());
        assert_eq!(waiting(Provider::Codex), 0);

        assert!(said.try_recv().is_err());
        // It can be given back by another thread than the one that took it.
        thread::spawn(move || drop(first)).join().unwrap();
        for thread in threads {
            thread.join().unwrap();
        }
        let order: Vec<_> = said.try_iter().collect();
        assert_eq!(order, [0, 0, 1, 1, 2, 2, 3, 3, 4, 4]);

        // Who fails while holding it gives it back.
        let failed = thread::spawn(|| {
            let _lock = hold(Provider::Claude);
            panic::resume_unwind(Box::new("as a bug would"));
        });
        assert!(failed.join().is_err());
        drop(hold(Provider::Claude));
    }
}
