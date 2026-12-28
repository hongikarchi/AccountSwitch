//! Switching by itself (SPEC 2.4): every minute, while it is turned on, a service whose account in use
//! has reached the threshold goes to another account, as if the user had chosen it.

use std::{
    thread,
    time::{Duration, Instant},
};

use serde_json::{json, Value};

use super::{
    javascript::{iso, now},
    Accounts, Failed,
};
use crate::programs::Provider;

const INTERVAL: Duration = Duration::from_secs(60);
/// No second switch of a service for so long, unless its account in use cannot be used at all. In
/// milliseconds.
const REST: i64 = 10 * 60_000;
const TURN: &str = "auto switch";

#[derive(Default)]
pub struct AutoSwitch {
    /// The latest switch and the latest one that failed, as the page gets them.
    last: Option<Value>,
    pub failure: Option<(Provider, Value)>,
    switched_at: [Option<i64>; 2],
}

impl AutoSwitch {
    pub fn row(&self) -> Value {
        let mut row = json!({});
        if let Some(last) = &self.last {
            row["last"] = last.clone();
        }
        if let Some((_, failure)) = &self.failure {
            row["failure"] = failure.clone();
        }
        row
    }
}

impl Accounts {
    /// Every minute for as long as the engine runs, the first time after a minute.
    pub fn check_again_and_again(&self) {
        #[cfg(feature = "stand-ins")]
        let interval = super::stand_ins::interval().unwrap_or(INTERVAL);
        #[cfg(not(feature = "stand-ins"))]
        let interval = INTERVAL;
        let mut took = Duration::ZERO;
        loop {
            thread::sleep(interval.saturating_sub(took));
            let began = Instant::now();
            self.check();
            took = began.elapsed();
        }
    }

    /// One look at both services, unless another thread is at it, and then at the notice.
    pub fn check(&self) {
        let state = self.state();
        if state.turns.contains(TURN) {
            return;
        }
        let Some(turn) = self.turn(state, TURN.to_owned()) else {
            return;
        };
        // What went wrong can be right in a minute.
        let _ = self.switch_where_needed();
        drop(turn);
        self.look_at_low_usage();
    }

    fn switch_where_needed(&self) -> Result<(), Failed> {
        if !self.state().settings()?.auto_switch {
            return Ok(());
        }
        for provider in Provider::ALL {
            let from = self.state().profiles.selected(provider).to_owned();
            let choice = self.choose(provider, &from)?;
            let mut state = self.state();
            let auto_switch = &mut state.auto_switch;
            let Some(choice) = choice else {
                // One that failed before is not needed any more.
                auto_switch
                    .failure
                    .take_if(|(failed, _)| *failed == provider);
                continue;
            };
            let now_ = now();
            let last = auto_switch.switched_at[provider as usize];
            if !choice.is_limited && last.is_some_and(|it| now_ - it < REST) {
                continue;
            }
            drop(state);
            let at = iso(now_ as f64);
            let switched = self.switch_to(provider, &choice.to);
            let auto_switch = &mut self.state().auto_switch;
            let (id, to) = (provider.id(), choice.to);
            if let Err(error) = switched {
                let code = error.code().unwrap_or("AUTO_SWITCH_FAILED");
                let failure = json!({ "provider": id, "to": to, "code": code, "at": at });
                auto_switch.failure = Some((provider, failure));
                continue;
            }
            auto_switch.switched_at[provider as usize] = Some(now());
            auto_switch.last = Some(json!({ "provider": id, "from": from, "to": to, "at": at }));
            auto_switch.failure = None;
        }
        Ok(())
    }
}
