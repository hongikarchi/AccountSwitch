//! How something of the setup ends before its time, and what the page says then: `StepStop` of
//! `install-context.ts`.

use std::io;

#[derive(Clone, Debug)]
pub struct Stop {
    /// `failed`, `needs-user` or `skipped`.
    pub status: &'static str,
    pub reason: &'static str,
    /// What the item's row says.
    pub message: String,
    /// The next step of the item may still try. Otherwise the item ends here, as after a declined
    /// elevation prompt (SPEC 3.6).
    pub fallback: bool,
    /// What went wrong that no step counts on. It goes to the log only.
    pub unexpected: Option<String>,
}

pub const INSTALL_FAILED: &str = "설치하지 못했습니다. 로그를 확인해 보세요.";

impl Stop {
    pub fn failed(reason: &'static str, message: impl Into<String>) -> Self {
        Self {
            status: "failed",
            reason,
            message: message.into(),
            fallback: false,
            unexpected: None,
        }
    }

    pub fn needs_user(reason: &'static str, message: impl Into<String>) -> Self {
        Self {
            status: "needs-user",
            ..Self::failed(reason, message)
        }
    }

    pub fn skipped(reason: &'static str, message: impl Into<String>) -> Self {
        Self {
            status: "skipped",
            ..Self::failed(reason, message)
        }
    }

    pub fn or_next_step(self) -> Self {
        Self {
            fallback: true,
            ..self
        }
    }

    pub fn cancelled() -> Self {
        Self::failed("CANCELLED", "취소됨")
    }

    pub fn timeout() -> Self {
        Self::failed("TIMEOUT", "시간이 너무 오래 걸려서 멈췄습니다.")
    }

    pub fn unexpected(why: impl Into<String>) -> Self {
        Self {
            unexpected: Some(why.into()),
            ..Self::failed("INTERNAL", INSTALL_FAILED)
        }
    }
}

/// What goes wrong with a file, where a step says nothing of its own about it.
impl From<io::Error> for Stop {
    fn from(error: io::Error) -> Self {
        Self::unexpected(error.to_string())
    }
}
