//! Making an account the login of the terminal and VS Code (SPEC 2.2). Refresh tokens change with every
//! renewal, so one login may live in only one place at a time: a switch first puts the login in use,
//! maybe renewed since, back into its owner's folder, and then the chosen one in its place.

use std::{fs, path::Path};

use super::{
    at,
    cli_locks::CliLocks,
    javascript,
    login_files::{check_kept_in_file, member, owner, read_login, Login, Part},
    profiles::Profiles,
    status::{status, Status},
    Accounts, Failed,
};
use crate::{login_lock, programs::Provider};

impl Accounts {
    /// Also while the CLI runs, see `cli_locks`.
    pub fn switch_to(&self, provider: Provider, id: &str) -> Result<(), Failed> {
        let _login = login_lock::hold(provider);
        let folder = {
            let state = self.change()?;
            if state.is_signing_in(provider) {
                return Err(Failed::Known("PROFILE_LOGIN_IN_PROGRESS"));
            }
            if state.profiles.selected(provider) == id {
                return Ok(());
            }
            state.profiles.directory(provider, id)?
        };
        if !matches!(status(provider, folder.as_deref()), Status::SignedIn) {
            return Err(Failed::Known("SUBSCRIPTION_LOGIN_REQUIRED"));
        }
        check_kept_in_file(provider)?;
        let _at_work = self.begin()?;
        let locks = CliLocks::take(provider, None, false, || self.has_ended())?;
        let mut state = self.change()?;
        let busy = state.is_signing_in(provider);
        let selected = select(&mut state.profiles, provider, id, busy);
        // Before anything else can happen: an engine that ended here would leave them behind.
        drop(locks);
        selected
    }
}

/// The login in use goes back to its owner's folder, then the choice is saved, then the chosen login is
/// put in its place. Saved in between, so that a switch that stops at any point leaves both logins
/// whole, until a token is renewed: the login switched away from is then in two places.
pub fn select(
    profiles: &mut Profiles,
    provider: Provider,
    id: &str,
    busy: bool,
) -> Result<(), Failed> {
    profiles.check(provider, id)?;
    let current = profiles.selected(provider).to_owned();
    if current == id {
        return Ok(());
    }
    if busy {
        return Err(Failed::Known("PROFILE_IN_USE"));
    }
    let from = profiles.folder(provider, &current)?;
    let to = profiles.folder(provider, id)?;
    let swap = Swap::begin(provider, &profiles.root, &from, &to)?;
    profiles.choose(provider, id)?;
    swap.finish(|| profiles.choose(provider, &current))
}

/// A switch whose first half is done: the login in use is in its owner's folder too.
struct Swap {
    provider: Provider,
    installed: Login,
    chosen: Login,
}

impl Swap {
    fn begin(provider: Provider, root: &Path, from: &Path, to: &Path) -> Result<Self, Failed> {
        let installed = read_login(provider, None)?;
        let chosen = read_login(provider, Some(to))?;
        // The login found at the very first switch is kept once, untouched, to restore by hand.
        let original = root.join(format!("original-{}", provider.id()));
        if !original.exists() {
            fs::create_dir(&original).map_err(at(&original))?;
            write_login(provider, &original, &installed)?;
        }
        // Signed in to another account outside the app: set aside instead of written over the owner's.
        let before = read_login(provider, Some(from))?;
        let differ = |of: fn(Provider, &Login) -> Option<String>| {
            let names = [&installed, &before].map(|it| of(provider, it));
            names
                .iter()
                .all(|it| it.as_ref().is_some_and(|it| !it.is_empty()))
                && names[0] != names[1]
        };
        if differ(owner) || differ(member) {
            let now = javascript::now();
            let aside = root.join(format!("set-aside-{}-{now}", provider.id()));
            fs::create_dir(&aside).map_err(at(&aside))?;
            write_login(provider, &aside, &installed)?;
        } else {
            write_login(provider, from, &installed)?;
        }
        Ok(Self {
            provider,
            installed,
            chosen,
        })
    }

    /// Puts the chosen login in place. When that fails the one before goes back, and then `undo` is
    /// called.
    fn finish(self, undo: impl FnOnce() -> Result<(), Failed>) -> Result<(), Failed> {
        let parts = Part::of(self.provider);
        for (count, (part, chosen)) in parts.iter().zip(&self.chosen).enumerate() {
            let Err(error) = part.write(None, chosen.as_ref()) else {
                continue;
            };
            // A file that failed is as it was; a keychain call that failed may have written or not.
            let changed = count + usize::from(*part == Part::Keychain);
            // When even this fails, the new choice stays: the next switch then sets the mixed login
            // aside, not over a whole one. What is told is the first failure.
            let _ = self.put_back(changed).and_then(|()| undo());
            return Err(error);
        }
        Ok(())
    }

    fn put_back(&self, changed: usize) -> Result<(), Failed> {
        let parts = Part::of(self.provider).iter().zip(&self.installed);
        for (part, installed) in parts.take(changed).collect::<Vec<_>>().into_iter().rev() {
            let put = part.write(None, installed.as_ref());
            if put.is_err() && part.read(None)? != *installed {
                return put;
            }
        }
        Ok(())
    }
}

fn write_login(provider: Provider, folder: &Path, login: &Login) -> Result<(), Failed> {
    let mut parts = Part::of(provider).iter().zip(login);
    parts.try_for_each(|(part, login)| part.write(Some(folder), login.as_ref()))
}

/// The account in use signed in again in the app: its folder still names who it was at the last switch.
/// The new login is noted there, or the next switch takes it for one made outside the app.
pub fn adopt(provider: Provider, folder: &Path) -> Result<(), Failed> {
    if owner(provider, &read_login(provider, Some(folder))?).is_none_or(|it| it.is_empty()) {
        return Ok(());
    }
    let installed = read_login(provider, None)?;
    // The name is the last part and goes first: if a token cannot be written after it, the next switch
    // still knows the owner and writes the whole login; the other way round it would not.
    let parts = Part::of(provider).iter().zip(&installed);
    for (part, login) in parts.collect::<Vec<_>>().into_iter().rev() {
        part.write(Some(folder), login.as_ref())?;
    }
    Ok(())
}
