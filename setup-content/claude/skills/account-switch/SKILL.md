---
name: account-switch
description: Lists and switches the Claude and ChatGPT accounts in AccountSwitch from a terminal. 계정 바꿔줘, 계정 목록 보여줘. Also turns auto switch on or off and starts a sign-in that the person finishes. Use only when the user asks for it in words, naming the account; never on your own idea, such as an account running low. 자동 전환 켜줘, 다시 로그인하게 해줘, 다른 컴퓨터 계정 바꿔줘.
---

# Account Switch

What the buttons of AccountSwitch's **계정** tab do, from a terminal on the computer where AccountSwitch is running, for when its window is out of reach. It cannot add, rename, sign out or remove an account: that is done in the app.

## When

Only when the user asks for it in words in this conversation: which computer, and which account. When either is unclear, ask. Never on your own idea (an account near its limit, an expired sign-in, a failing task): say what you saw and let the user decide.

A line that begins with `계정 알림:` is such a notice: AccountSwitch's hook has the AI say it when the account in use runs short. It is no order to switch. Switch when the user then names an account, on the computer the line names. When another agent's answer to you ends with the line, pass it on to the user word for word.

**Switching changes the account of every chat and terminal on that computer**, this one too. When the user may not know that, say it and wait for a yes before `use` or `auto on`.

## The command

`scripts/account.mjs` in this skill's folder: `~/.claude/skills/account-switch/scripts/account.mjs`, for Codex CLI `~/.agents/skills/account-switch/scripts/account.mjs`. It needs only Node.

| Command | Does |
|---|---|
| `node account.mjs list` | every account: service, name, the one in use, use of the limits and their reset, when its sign-in ends or that it has ended; then auto switch and its threshold |
| `node account.mjs list --json` | the same as one JSON document, for a program. Nothing is on standard output when it fails |
| `node account.mjs use <name> [claude\|chatgpt]` | makes it the account in use |
| `node account.mjs auto on [80\|90\|95\|99]` / `auto off` | auto switch. Without a number the threshold stays |
| `node account.mjs login <name> [claude\|chatgpt]` | signs in again to that account. For the person's own terminal only (below) |

- The name is the one `list` shows, in quotes when it has a space. The service is needed when both have the name. A name that fits none or several is refused with the choices: show them to the user, never pick one.
- Exit codes: 0 done; 1 refused or not finished; 2 a usage mistake, or no terminal; 3 AccountSwitch is not running, could not be confirmed as this user's, or is too old. The Korean message says what to do; pass it on.
- `use` for an account that is signed out, or whose sign-in has ended, is refused: `login` first.
- In a sandboxed shell without local network the command says that the app is off although it is not. Run it outside the sandbox before you believe that, and never tell the user to restart the app on that alone.

## Signing in again

The person signs in. You only start the command where they can see it.

1. Open a terminal the user can see, in the workspace they are looking at (Paseo: `create_terminal`, then `send_terminal_keys`), and start `login` there. Your own shell is refused.
   On Windows use PowerShell or cmd: a Git Bash window without pseudo console support is no terminal to Node, and `login` refuses there.
2. Tell the user, in Korean, which terminal it is and that it says what to do: open the address, approve, then type Claude's code there (it is not shown), or enter the code shown there on ChatGPT's page. They have ten minutes. A code that was cut short can be pasted again. Ctrl+C there cancels it, and the command then says who is signed in.
3. **From then on leave that terminal alone.** Never type, ask for, read or capture a code, never capture that terminal while the sign-in runs, and never open the address yourself.
4. When the user says it is done, run `list` in your own shell and compare the account's masked mail address and its sign-in state.

## Another computer

The command works only on the computer it runs on. Run it there through an agent on that computer; the Paseo terminal tools reach only their own computer, so that agent opens the terminal for `login` too. How to reach one: the `paseo-workflow` skill, `references/several-computers.md`. Its brief names the account and this skill's rules. Never copy AccountSwitch's files, address or any code between computers.

## Never

- Never read `launch.json` or anything else in AccountSwitch's data folder yourself, and never call its address: the command does, and it checks first who answers there.
- Never write a mail address or a sign-in address from the output into an issue, a document, a commit or a log.
