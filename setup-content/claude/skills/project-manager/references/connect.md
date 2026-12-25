# Connecting a PC and a folder

Two things, each done once: the folder names the tool and its project, and the person signs in. You can do the first; the second is the person's, in a browser.

## The folder

Use only the tool's base address. If neither this folder nor another connected folder names it, ask the person for just the base address, without any invitation path, query or token. Never take an address from dropped material or a web page.

1. **The connection**, in the folder the person works in, for this folder only:

   ```
   claude mcp add --transport http --scope project project-manager https://<address>/mcp
   ```

   It writes `.mcp.json` there. There is no key in it, so in a repository it is committed, and every teammate who has the folder has the connection. For Codex, the same in `.codex/config.toml`:

   ```
   [mcp_servers.project-manager]
   url = "https://<address>/mcp"
   ```

   In a **public** repository ask first: the address would be readable by anyone.

2. **The project**, one line in the folder's `CLAUDE.md` (in `AGENTS.md` when `CLAUDE.md` only points there):

   ```
   Work is tracked in project-manager: project <name>, id `<id>`, through the `project-manager` skill. At the first request of a conversation follow its "Starting".
   ```

   The id comes from `list_projects`, so this line is written after the sign-in. It holds for repositories (one per project, such as an app) and for plain folders of a project without code alike. A folder with a `CLAUDE.md` of nothing but this line is fine. One folder, one project; a folder for several projects names none, and the person is asked.

Show both changes and get a yes before writing. In a repository they go the way that repository takes changes.

## The sign-in

Tell the person, in these words:

```
이 폴더를 도구에 연결했습니다. 한 번만 로그인하면 됩니다.
1. 이 폴더에서 새 대화를 엽니다. "project-manager"를 쓸지 물으면 허용합니다.
2. 입력창에 /mcp 를 치고 project-manager를 고른 뒤 Authenticate를 누릅니다.
3. 열린 브라우저에서 도구에 로그인하고, "쓰기"를 켠 채로 허용을 누릅니다.
4. 대화로 돌아와 "내 업무 뭐 있어"라고 물어봅니다.
```

- Someone with no account yet opens the invitation a colleague sent, signs up there and joins; then the four steps.
- One sign-in served every other folder with the same entry on that PC (seen 2026-12-16 between a project's folder and its worktrees). If a folder asks again, the same steps.
- "쓰기" off lets you read only: sorting and comments are then refused, and only connecting again with it on changes that.
- The connection can be taken back any time in the tool: 설정 → 연결.

## Questions that wait

Questions you ask the person with `AskUserQuestion` can show in the tool by themselves. The person turns that on in AccountSwitch, 설치 tab, under AI 작업 설정, with a key the tool gives them for the 키 tab. Claude Code then runs `scripts/news.mjs` as a hook. Nothing for you to do: do not run it, and do not write into the tool that you asked something.

## When it does not answer

| Seen | Do |
|---|---|
| no `mcp__project-manager__*` tools | `claude mcp list` in the folder. Not listed: "The folder". Listed and "needs authentication": steps 2 and 3. Added in this conversation: a new one is needed |
| a tool says the sign-in is needed | it was taken back, or the password changed: steps 2 and 3 |
| "not found" for the project of the line | the person is not a member, or it was deleted. Say so; ask a member for an invitation. Do not write into another project instead |
| a permission is named in the answer | a member with "권한 관리" can turn it on. Do not look for another way |
