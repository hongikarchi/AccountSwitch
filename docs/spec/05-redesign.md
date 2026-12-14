## 5. Redesign

Every screen follows `DESIGN.md`. Functional constraints:

- Same endpoints and behavior; only markup and CSS change for the 계정 tab, with these exceptions: usage turns red at 100 % instead of 90 % (`DESIGN.md` §5.3 "red at limit"); login-expiry and lookup-failure notes are red; a list that never loads shows an error state with 다시 시도 instead of a guessed default row; the connection error has a 다시 시도 button; the theme follows a live system change until the user chooses; adding an account is folded behind a "+ 계정 추가" button, and Enter in the field adds it; an account's ⋯ menu holds 이름 변경, 다시 로그인 (로그인 when signed out), 로그아웃 and 제거 only, since 기본 브라우저로 로그인 and 명령으로 로그인 went (user, 2026-12-11, #155; 기본 브라우저로 로그인 stays as the second button of a failed login whose code login is blocked, and the engine keeps `login-command`); the auto-switch threshold offers 80, 90, 95 and 99 % (user, 2026-12-11, #155: switch only when an account is nearly used up).
- Theme toggle: the two-state pill of `DESIGN.md` §5.2, at the right end of the header, same storage key; system theme until the user chooses.
- Fonts are bundled in the build (CSP forbids remote fonts).
