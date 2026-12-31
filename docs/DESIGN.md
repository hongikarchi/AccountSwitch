# AccountSwitch design

Goal: a finished-looking black-and-white interface with a clear type hierarchy. Color appears only where it carries meaning: the provider identity (Claude, ChatGPT) and errors. It comes from typography, spacing and restraint, not decoration.

## 1. References

Linked, not copied (public repo). What to take from each:

| Reference | Take | Leave |
|---|---|---|
| [Toggle "Future⁰¹ Now⁰²"](https://i.pinimg.com/1200x/92/d8/ed/92d8ed58d67950900269c884a19cf69e.jpg) | Theme toggle shape: a pill track, one half filled black, a light knob carrying the active label | The poster layout around it, the index numbers, the large labels |
| [Chart card states](https://i.pinimg.com/1200x/b8/3e/db/b83edbf399c1e945d201bac072035895.jpg) | Hairline cards on near-white, small grey title over a big number, segmented control, designed empty and error states with a single Retry | Blue line color |
| [Line chart, Apple style](https://i.pinimg.com/1200x/66/fd/e1/66fde1530b712f66dbf13bb76dce9206.jpg) | One dark line, grey for the projected part, labels on thin leader lines, no gridlines | – |
| [Store Performance Overview](https://i.pinimg.com/1200x/8a/23/e5/8a23e52d956bbf5235d45b21c42ddee4.jpg) | Type scale: very large tight headline, small labels, big numbers with older values in grey, square monochrome icon tiles, light grey panels without borders | – |
| [Invoice](https://i.pinimg.com/736x/e7/a4/de/e7a4de6b454e80380ef1ee6b443bee9c.jpg) | Black and white with one accent color used only for the key value; table rules instead of boxes; uppercase small labels | Heavy display font |
| [Management overview](https://i.pinimg.com/1200x/99/76/dc/9976dce1cf96a85d3f5352633c333cf8.jpg) | Thin weights for large headings, quiet grey surfaces, list rows with a chevron | Glass blur, colored dots everywhere |
| [Dashboard with operator panel](https://i.pinimg.com/1200x/69/a0/24/69a0241335efeaeebcb8ae9acd67371c.jpg) | Black logo tile, header with small icon buttons, stat cards with a footer link row, list rows with icon tile + two lines + right-aligned meta | – |
| [Vertical stepper](https://i.pinimg.com/736x/f1/73/fb/f173fb802075068d692f15ad585588e4.jpg) | Setup wizard layout (§5.6) | Blue; ours is black |

Avoid (the "AI-made" look): gradients, glass blur, glow, colored shadows, emoji, an icon on every line, every surface a rounded card, pastel badges for everything, centered marketing copy.

## 2. Principles

1. Hierarchy by type size and weight first, then grey value, then space. Borders last.
2. Black, white, and greys. Provider color only on the provider mark, its usage bar fill, and its 사용 중 marker. Red only for errors and limits.
3. Numbers are the content: clear, tabular, aligned right. They never outgrow the section title; the bar beside them already carries the weight.
4. One primary action per area, in solid black (white in dark mode).
5. Everything aligns to a 4 px grid and one left edge per column.
6. Room first (user, 2026-11-06: the first build felt cramped and its big type too big). When a screen feels full, remove or fold something before shrinking anything. A one-off action stays folded until asked for. Each account is one outlined box (5.3), and so is each card on the program screen (5.6); elsewhere a hairline only separates two things and never closes a list.
7. Two tones for every UI string, on every tab and in the Windows and Mac shells, engine messages included (user, 2026-12-15, #296; replaces the 해요체 rule of #155):
   - **Short text** (buttons, labels, states, tooltips, headings, short status lines) is a noun form with no sentence ending: "저장됨", "연결 안 됨", "다시 연결 필요", "확인 실패", "설치 중…", "다른 탭을 봐도 설치 계속". No final period.
   - **Longer text** (explanations, notices, errors that are a full sentence, confirm dialogs) is 합쇼체 with a period: "설정 파일을 찾지 못했습니다.", "다시 시작하세요." A request stays "~하세요"; "~해 주세요" only where "~하세요" would sound like an order to someone being helped.
   - **Questions** in confirms are "~할까요?" ("연결을 끊을까요?", "지울까요?"), the one pattern everywhere: 합쇼체 has no natural form for offering an action ("끊습니까?" asks a fact, "끊겠습니까?" is stiff).
   - Usual conversions: 했어요 → 했습니다 (long) or 됨/완료 (short); 해야 해요 → 필요; 하지 못했어요 → 실패 (short) or 하지 못했습니다 (long); 중이에요 → 중…; 없어요 → 없음 (short) or 없습니다 (long). Keep the meaning, and cut words the screen does not need.
   - Programs go by their official names, Claude Code and Codex CLI; the account services are Claude and ChatGPT (#155).
8. No text that the screen already says (user, 2026-12-14, #217, the whole proposal). A state shown by a mark or by the button beside it has no word; a word repeated on every row is an icon (5.9); advice only some need is a "?" (5.5). Never taken away: the only way to learn of an error, of why a button is off, or of what to do next.

## 3. Tokens

```css
:root {                 /* light */
  --bg: #ffffff;
  --panel: #f6f6f6;      /* light grey panel, no border */
  --line: #e5e5e5;       /* hairline */
  --line-strong: #111111;
  --text: #111111;
  --muted: #6e6e6e;      /* secondary text */
  --faint: #a8a8a8;      /* tertiary, disabled, old values */
  --inverse-bg: #111111;
  --inverse-text: #ffffff;
  --danger: #d4351c;
  --claude: #d97757;
  --chatgpt: #10a37f;
}
[data-theme='dark'] {
  --bg: #0c0c0c;
  --panel: #161616;
  --line: #262626;
  --line-strong: #f2f2f2;
  --text: #f2f2f2;
  --muted: #9b9b9b;
  --faint: #5c5c5c;
  --inverse-bg: #f2f2f2;
  --inverse-text: #0c0c0c;
  --danger: #ff6a55;
  --claude: #e08a6d;
  --chatgpt: #2fbf98;
}
```

Radii: 6 px controls, 10 px panels, 999 px pills. Shadows: none, except menus and the folder popover (`0 8px 24px rgb(0 0 0 / 0.12)`).

## 4. Type

Font: Pretendard (Korean and Latin, OFL), bundled as `woff2` in the build because the CSP blocks remote fonts. Fallback `'Malgun Gothic', system-ui, sans-serif`. Numbers use `font-variant-numeric: tabular-nums`.

Monospace (`--font-mono`): `ui-monospace, 'Cascadia Mono', Consolas, 'SF Mono', Menlo, monospace`. Chromium on Windows ignores `ui-monospace`, and its generic `monospace` on a Korean system is GulimChe, whose Latin letters read as full-width (user, 2026-11-26), so named fonts come before the generic one.

| Role | Size / line | Weight | Tracking | Use |
|---|---|---|---|---|
| Display | 24 / 32 | 600 | -0.02em | Wizard step title on its first screen, empty states |
| H1 | 18 / 26 | 600 | -0.01em | Provider name (Claude, ChatGPT), tab page title |
| H2 | 15 / 22 | 600 | 0 | Step title, section title |
| Number | 14 / 18 | 500 | 0 | Usage percent, the size of a button's text (user, 2026-11-08) |
| Body | 14 / 22 | 400 | 0 | Rows, descriptions |
| Small | 12 / 18 | 400 | 0 | Meta: e-mail, plan, reset time, versions |
| Label | 12 / 16 | 500 | 0, uppercase for Latin | Column labels, step index |

A superscript count at 0.75 em, top-aligned, in the stepper group label only. It says how many items the group has. The theme toggle has no numbers: there they meant nothing (user, 2026-11-06).

## 5. Components

### 5.1 Header

Two things only. Left: tabs 계정 · 설치 · 키 as text with a 2 px underline on the active tab (on macOS 설치 holds only AI 작업 설정, 5.6; 키 is 5.8). Right: the theme toggle (5.2). Header height 64 px, hairline below. The launch buttons sit with 새로고침 (5.3).

The window's title bar right above already carries the icon and the name "AccountSwitch", so the page has no logo (user, 2026-11-07). The name stays in the page as a heading hidden from view.

### 5.2 Theme toggle

At the right end of the header, on both tabs. A pill 96 × 28 px. The track is `--inverse-bg`; a knob `--bg` 46 × 24 px slides between halves. Labels "Light" and "Dark" (12 px, 500): the active label sits in the knob in `--text`, the other on the track in `--inverse-text` at 70 %. Knob moves with `transform` 260 ms `cubic-bezier(.2,.8,.2,1)`; the page colors cross-fade 200 ms. `role="switch"`, `aria-checked`, Korean `aria-label="화면 테마"`. With `prefers-reduced-motion`, no slide.

### 5.3 Account section (계정 tab)

- Two columns (Claude | ChatGPT), 32 px apart, when the window is wider than 880 px, else stacked 48 px apart. The shell opens at 760 px, so stacked is the usual view.
- Section head: provider mark dot (8 px, provider color) + name (H1). No count: the boxes show it (#217).
- Each account is one box: 1 px `--line`, 10 px radius, 12 px padding top and bottom and 16 px at the sides, 8 px between boxes. The account in use has its box in the service's color (`--accent`: Claude orange, ChatGPT green) at 2 px, so which one is in use shows at a glance (user, 2026-11-09); the second pixel is an inner shadow, so its content does not move. Several accounts should fit in the window without scrolling, so the boxes stay compact (user, 2026-11-08). The user missed the per-account boxes of 0.2 once they were gone (2026-11-06). Row: name (Body 500) with 사용 중 as a small provider-colored text marker, meta line (Small, muted: e-mail · plan · login end), right side actions (사용 or 로그인 as secondary button, ⋯ menu). A signed-out account has no meta line: its 로그인 says it. An account whose login expired has 로그인 too, with "로그인 만료" under its usage (#217).
- Usage under the row, 8 px below it, its lines 4 px apart: inside a box, things sit a little closer than the space around it (user, 2026-11-07). Label column (5시간, 7일, model limits; Label) · 6 px bar (4 px was too thin to read, user, 2026-11-08) (track `--line`, fill provider color, red at limit) · percent (Number) · reset time (Small, muted). Fixed column widths so bars align across rows.
- A Claude Code update that stopped midway (SPEC 3.10) puts one notice box between the section head and the accounts. It is shaped like an account box (10 px radius, 12 px and 16 px padding, 8 px above the list), but with a 1 px `--line-strong` border so it reads as something to act on. Its text is Small. A secondary **고치기** sits at the right and says "고치는 중…", disabled, while the run goes. A failure adds a second line in `--danger`. The accounts stay visible under it.
- Adding an account is folded into one text button "+ 계정 추가" under the list. Pressing it opens the name field with 추가 and 취소; it closes again once the account is added.
- The window a line stands for is named by what the service reports: "5시간", "7일". Once the service has answered, a shorter window it did not report has no line, for ChatGPT (user, 2026-11-07) and for Claude (user, 2026-12-29, #454) alike. Before any answer the line is there with "—". "짧은 한도" is gone (user, 2026-11-07).
- A ChatGPT account with saved resets (SPEC 2.3) shows them on its meta line, after the text: the ticket icon (5.9) and the day as month/day, "1/10", in the line's own size and `--muted`, tabular numbers (user, 2026-12-31, #504). One icon with its day for each different day, the earliest first. 12 px before each, 4 px between icon and day. The tooltip, also the accessible label, says until when, in the computer's local time and with the minutes left off: "초기화 쿠폰, 1월 10일 오전 3시까지".
  - Several on one day: "1/10 ×2", tooltip "초기화 쿠폰 2장, 1월 10일 오전 3시까지" with the first end of that day.
  - Without a known day: the icon alone, once and last, tooltip "초기화 쿠폰 2장".
  - What does not fit beside the text goes to a line under it, and a mail address too long for the line breaks; neither goes under the buttons. Without a saved reset there is nothing.
- The bottom row of the tab: 자동 전환 on the left; **Paseo 열기** (primary) and **터미널 열기** (secondary), always both, then the 새로고침 icon (5.9) on the right (SPEC 4, Windows only). There is no model select: the model is chosen in Paseo (user, 2026-11-26). Paseo 열기 goes straight to the folder dialog; without Paseo it shows the install line of SPEC 4.1 under the buttons instead (Small, `--muted`, with 설치 탭으로 and 닫기 text buttons). After the folder is opened for the first time, the user clicks the folder in Paseo's list and `+` to start a chat; AccountSwitch says nothing about it on screen. 터미널 열기 first opens a small popover above it (5.5) with one row per installed program, "Claude Code" and "Codex CLI", then the folder dialog; with one program installed it goes straight to the folder dialog. The popover closes on Escape, a click outside, or Tab leaving it, and focus returns to the button. While Paseo opens, Paseo 열기 reads "여는 중…" and is disabled. Their disabled help and their failures sit on a line of their own under the buttons: Small, right-aligned, help in `--muted`, a failure in `--danger` with a 닫기 text button. A failure of the browser's path field shows inside the field's popover instead.
- The bottom row is one family (user, 2026-11-07): the launch buttons have the theme toggle's height, shape and text: a 28 px pill with 12 px 500 text. Each is as wide as its label plus 10 px a side, snug like the toggle's labels; a fixed width left too much room and pushed the row past one line (user, 2026-11-07). Fills stay as in 5.4: the main launch button primary. 자동 전환 uses the same 12 px 500 text and its threshold select the same 28 px pill. Since #7 every button has this shape (5.4).
- The time of the last check is in the tooltip of the 새로고침 icon (#217), so the row is one line until there is something to say: notes about auto switch, failures, and accounts that are signed out since an update (SPEC 2.7) take a line under the buttons, from the left.
- Without its CLI a service shows the empty state (5.7) "Claude Code 설치 안 됨" and one button **설치 탭으로**, on both systems; it goes to that row of the 설치 tab (#217). No command to paste: the 설치 tab does it.
- A copy button (주소 복사, 코드 복사) answers where it was pressed: a check in place of its label for two seconds; when copying fails, "직접 선택해 복사하세요." beside it (#217).
- The bottom row, with the line under it, is the tab's foot (7): always at the window's bottom edge, outside what scrolls (user, 2026-12-11, #155; 2026-12-14, #213). 16 px above and below. So Paseo 열기 stays in reach however many accounts there are.
- **The sign-in panel** (user, 2026-12-14, #215: "지금 화면에서 글만 줄이기"): `--panel`, under the account's row. A head line "Claude 로그인" or "ChatGPT 로그인", the time left (Small, `--muted`) and 취소 (text); then two numbered steps, each a short title over its controls and no sentence: "브라우저에서 로그인" with **주소 복사** and the link "기본 브라우저로 열기"; then for Claude "코드 붙여 넣기" with the field 승인 코드 and **확인** (primary), for ChatGPT "브라우저에 코드 입력" with the code and **코드 복사**. The advice about Claude's confirmation e-mail is a "?" (5.5) beside the first title. The sign-in in the default browser has the head and the first step's controls only.
- **제거** asks inside the account's own box, right under the row it was pressed on (user, 2026-12-14, #214): never a browser dialog, which WebView2 pins to the window's top edge and cuts off in a narrow window. A `--panel` area: "'이름' 계정을 제거할까요?" (Body 500), one Small line saying that this account's settings and history on this PC go too (for the first account also that it does not come back), then **제거** (secondary, `--danger` text) and 취소 (text). It scrolls into view and takes the keyboard; Esc cancels and the keyboard returns to ⋯. A failure stays there in `--danger`. One confirmation at a time.
- Drag to reorder keeps today's behavior; the dragged row lifts with the menu shadow.

### 5.4 Buttons

Every button has one shape (user, 2026-11-09, #7): the theme toggle's pill. 28 px high, 999 px radius, 12 px 500 text, 10 px each side of the label, as wide as its label. Only the fill tells them apart.

- Primary: `--inverse-bg` fill, `--inverse-text`; hover 85 % opacity.
- Secondary: transparent, 1 px `--line`, text `--text`; hover `--panel`.
- Text button: no border, no shape, `--muted` in the size of the text around it; hover `--text`.
- Disabled: 40 % opacity.
- Not buttons in look, though `<button>` in code: the tabs (4), menu items (5.5), the icon buttons (5.9), and the two choice rows of the setup start (5.6).
- One-line text fields match: 28 px high, 12 px text, 6 px radius (user, 2026-11-09). A multi-line field keeps 36 px at least.

### 5.5 Menus and popovers

`--bg`, 1 px `--line`, 10 px radius, the one allowed shadow. Items 36 px high, hover `--panel`. Destructive item text in `--danger`. A menu that opens past the edge of the scroll area is scrolled into view.

A "?" holds advice that only some people need: a 16 px circle, 1 px `--line`, `--muted`, right after the title it belongs to. Pointing at it, or reaching it with the keyboard or a tap, shows the sentence in a small popover (Small, at most 260 px wide) under it, moved as needed to stay inside the scroll area, or above it when there is no room under.

### 5.6 Setup stepper (설치 tab)

Vertical, after the reference stepper, in black and white:

- Node 24 px circle on the left, connector 1 px between nodes.
- Done: filled `--text` circle with a check in `--bg`; connector below it `--text`.
- Running: 2 px `--faint` ring with a slowly rotating `--text` arc, because an arc does not show on a `--text` ring; a static full `--text` ring with `prefers-reduced-motion`; text column fully opaque.
- Pending: 1.5 px `--faint` ring; connector `--line`; text in `--muted`.
- Failed: 2 px `--danger` ring with `!`; message in `--danger`; actions 다시 시도 (secondary), 건너뛰기 (text), 로그 보기 (text).
- Needs user (e.g. Rhino missing): `--text` ring with an arrow; one link-style action.
- 버전 다름: `--text` ring with `≠`. Unknown (no answer from a check): `--faint` ring with `?`. Skipped: `--faint` ring with `–`.
- Each step: meta line (Small, muted: found version or time, and "2.54.0 · 새 버전 2.56.1.2" with a newer one, SPEC 3.13; none when there is nothing but the state to say, since the node shows it: the words 설치됨, 없음, 기다리는 중 and 모두 설치됨 are the node's tooltip and accessible label, #217), title (H2), the install button at the right; group label above the first step of a group (Label). The one-line description (Body, muted) shows only on an unfolded row and on the rows inside it (SPEC 3.2, #63), so a folded list reads as names, states and buttons.
- Every install control is the same secondary 설치 at the right of its row. The row of the connections an earlier version left for every project has 정리 in its place (SPEC 3.2, ADR-033); its node is the `≠` ring with the tooltip 정리할 수 있음, and its one line, Small and muted, says what removing them stops. With only projects to see to first (SPEC 3.2, #250) it has no button and the 직접 해야 함 node, with the same kind of line. A row with a newer version of ours has 업데이트 in the same place and shape (SPEC 3.13). There are no checkboxes on the checklist (user, 2026-11-27, #63), but for the one switch under AI 작업 설정 (below).
- Rhino and Blender are steps too, one row each with a node: meta "6개 중 4개 설치됨", title, and the same secondary 설치 at the right, which installs what is missing; the one line shows once unfolded. A chevron right after the title (5.9; down 펼치기, up 접기) unfolds their items as a smaller stepper inside the step; a group with something to look at stays unfolded. Claude Code and Codex CLI are ordinary rows under the base items.
- Installed rows fold (SPEC 3.2, #35) into one step at the end of their list: a done node, title "설치된 항목 N개" (H2), no line of names (#63), and the same chevron. Unfolded, the rows sit inside it as a sublist, the same as a group's items. One sign for unfolding anywhere on the tab (#63, #217).
- Each group is its own list, so connectors break between groups. 20 px between steps, 32 px between groups, 12 px from a group label to its first step; inside a step its lines sit 4 px apart, and a group's own steps start 16 px under it (user, 2026-12-11, #155: the list was spread too thin).
- Summary bar, the tab's foot (7), always at the window's bottom edge: "8개 중 5개 완료" at the left, counting the same items 전체 설치 covers (SPEC 3.2); at the right the 다시 확인 icon (5.9), which turns while the check runs, 모두 업데이트 (secondary, only with two or more rows to update, SPEC 3.13), and the primary 전체 설치 (#63), disabled when nothing automatic is missing from the recommended list (SPEC 3.2), during the check and during a run. When no terminal program is in use, 전체 설치 opens the program screen. During a run the bar holds the run's count, 로그 보기 and 취소 instead. A confirmation (Blender warning, 정리) is one inline panel above the bar, not a modal.
- The line under the title is there only for what cannot be seen: how a run ended, and during one "다른 탭을 봐도 설치 계속" (#217).
- 처음으로 is a text button at the right of the checklist title, back to the first screen.
- A run never changes the screen: the checklist stays, and the rows in the run take their state in place, so the user sees the ring turn on the row they pressed (user, 2026-11-08). Only the title, the summary bar (count and 취소) and the off controls tell that a run is on.

AI 작업 설정 (SPEC 3.11) is the last row under "필요하면 더 고르세요", after Rhino and Blender. Its one item is the row itself, with no 펼치기 level, because a group of one would only unfold into the same row. It is no card on the program screen, but 다음 and 전체 설치 run it too, last (user, 2026-12-14, #216, ADR-032).

- It is an ordinary row, with nothing to choose (user, 2026-12-10, #114, ADR-024): meta, title, and while something is left to write the same secondary 설치 at its right as every row. One press starts the run. There is no panel, no radio, no table and no second button.
- Under the title, the row's lines in the usual places, all Small and `--muted`: first one note that says what a press would do and names what it found changed and will back up and replace (SPEC 3.11; where the backups go is its tooltip), then the parts list, at most six lines (전체 규칙, Codex CLI 규칙, Claude 설정, 스킬 17개 중 2개 남음, Codex CLI 스킬, Paseo 설정) each with a check or an empty ring before it (됨, 아직 안 됨 as tooltip and label), as every parts list on the tab. The note is text only: nothing in it can be pressed, and 설치 never waits for it.
- Last in the row, 8 px under what is above them, two checkboxes under each other, each with its label in the size and weight of 자동 전환 (5.3) and a "?" (5.5): "쓰는 계정이 부족해지면 채팅에서 알리기", with when it is said and that it stays off once turned off (ADR-048), then "질문이 기다리면 project-manager에 알리기", with what is sent and the key it needs (SPEC 3.11, ADR-045). They are settings of their own, not choices about 설치: each takes effect at the press, and when that fails one Small line in `--danger` under it says why. While the row is in a run they are not shown.
- During the run the row shows the running ring like any row. When the run ends, the note is the result (what was put in, which files were found changed and were backed up and replaced, where the backup is), and it stays until the next run.
- Once installed, the row is a plain done row. It never folds into "설치된 항목 N개".
- A catalog with no terminal program to pick (none today) shows the same row, with no first screen.

The first screen of the wizard: Display title "이 PC 준비" ("이 Mac 준비" on macOS), two large choice rows (이미 세팅됨 — 점검만 / 자동 설정), each with one line of explanation.

The program screen, after 자동 설정: title "쓰는 프로그램 고르기" with 처음으로 at its right, and a card for each optional group of equal width, 12 px apart, in catalog order: Claude Code, Codex CLI, Paseo, ego lite, Rhino, Blender, ZWCAD (seven cards: two rows of five columns from 640 px up). Five columns from 640 px up, three below that. A card is 96 px high with a 10 px radius and 1 px `--line`, its name centered (H2); the whole card is the press target, hover `--panel`. There is no visible checkbox: a ticked card has a 2 px `--line-strong` border, and that is enough (user, 2026-11-08). The keyboard reaches a hidden checkbox, shown by a focus ring on the card. A card with all its items there cannot be pressed: name in `--muted`, a check under it (설치됨 as tooltip and label). ZWCAD's has its release beside the check ("2023") (SPEC 3.3). Names only: the user chose no logos (2026-11-07), and no descriptions. Under the cards only the summary bar with the primary 다음, which says "확인 중…" while the check runs.

Pressing 다음 without Claude Code or Codex CLI opens a warning window, the one modal of the app, because the user asked for a window here (2026-11-08): `--bg`, 10 px radius, the one allowed shadow, a dimmed backdrop, title (H2) and the primary 확인; the title says it all (#217). Esc closes it too.

### 5.7 Empty and error states

After the chart-card reference: a small outlined illustration tile, one bold line, one muted line, one secondary button. No color.

### 5.8 키 tab (SPEC 8.5)

The third tab of the header, after 계정 and 설치 (user, 2026-12-11). Black, white and greys only, by sections 2 to 5.7: no color but `--danger` for errors and the 지우기 confirmation, no boxes around rows, icons as in 5.9.

- Short and plain (user, 2026-12-14, #206: "너무 길다", the grey notes read as disclaimers). Every row is one line; grey text appears only when it asks for something (a missing CLI, empty git settings, an error). Rows 8 px top and bottom, 24 px between parts.
- Page head as on the 설치 tab: title "키와 로그인" (H1). Nothing else: no line under it (#217), no list of notes. What must never be stored is said by the save error (SPEC 8.5).
- First of the parts, above "API 키", a part titled "연결" (H2) with three rows in this order: **GitHub** (SPEC 8.6, #165), **Cloudflare** and **Vercel** (SPEC 8.7, #169, #170). One component draws all three (`src/ui/keys/service-connect.tsx`), laid out like the rows below: the title on the left, no line under it, and at the right the state (Small): a check (연결됨 as tooltip and label) with the account in `--font-mono`, nothing to see when not connected ("연결 안 됨" for a screen reader; 연결 says it), "다시 연결 필요" or "확인 실패"; then **연결** (secondary) or **연결 끊기** (text button). 연결 끊기 turns the right side into "연결을 끊을까요?" with **연결 끊기** (text, `--danger`) and 취소, as 지우기 does, and a "?" that says what stays. With the CLI missing, the right side is one link-like text button "설치 탭에서 설치" to that row of the 설치 tab, with "gh 없음" and the like as its tooltip (#217). GitHub only (SPEC 8.6, #28): while the row offers 연결, the icon link **가입** right after the title, as **열기** below, to GitHub's sign-up page; when the engine says the git settings are incomplete, **git 설정 채우기** (Small text button, "채우는 중…" while it runs) under the row with a "?" that says "이 PC의 git 설정 일부가 비어 있습니다."
- While a sign-in runs, a panel under the row, the 계정 tab's login panel (`--panel`, radius `--radius-panel`): a bold line "브라우저에 이 코드를 붙여 넣고 승인하세요", the time left (Small, `--muted`) and 취소 (text) on the same line; under it the code in `--font-mono` at 24 px, weight 600, letter-spacing 0.12em, so it reads at a glance (like Claude's own sign-in); beside it **코드 복사** (secondary) and "브라우저 다시 열기" (Small link, `--muted`); under them "클립보드에 복사됨" (Small, `--muted`) when gh copied it. No spinner: "코드를 받는 중…" (Small, `--muted`) until the code is there. Cloudflare and Vercel use the same panel with their own heading (SPEC 8.7): Cloudflare shows no code, the time left of wrangler's two minutes, and "브라우저 다시 열기" to the address wrangler printed; Vercel shows its code without **코드 복사** (its page already holds it), no time left (Vercel does not say), and the link to its device page. Before the address arrives they say "브라우저를 여는 중…".
- Three parts, each with a section title (H2): "API 키", "Cloudflare 배포" and "사이트 로그인" (#209). Cloudflare 배포 has one row per Cloudflare account, titled with the account label alone, and **+ 계정 추가** under it in place of "+ 직접 추가": its fields are 계정 이름 (mono, upper-cased as typed) and 토큰 (a password field), with the same 저장 and 취소. Rows are separated by a hairline, as in a plain list; no boxes, so they do not read as accounts.
- A row: its Korean title (Body 500, the UI font), and right after it, for a known entry, the icon link **열기** (5.9) to where the value is got, in the default browser (user, 2026-12-11, #155: a plain name first, and the place to get the key one press away). Nothing under it: the name, its line of explanation and a login's site address are the row's tooltip (`title`) after the whole title, in that order, a part that would repeat the title left out. The title and the right side are centred on one line. Every row stays one line (user, 2026-12-14, #217): a long title, such as the description of the user's own entry, ends in … with the whole of it in the tooltip, and the right side never shrinks. At the right: the state as an icon, not a word (user, 2026-12-14, #217) — a 16 px check in `--text` for a stored entry, with "저장됨 ····abcd" as its tooltip and accessible label, and nothing to see for an empty one, whose 입력 already says it ("비어 있음" for a screen reader only) — then **입력** (secondary) for an empty one, or the icons **바꾸기** and **지우기** for a stored one.
- 입력 or 바꾸기 unfolds the fields under the row, one per line, 28 px high (5.4): a password field for a key's value; 사이트 주소 (read-only text in `--muted` for a shipped site), 아이디 and 비밀번호 for a login, and no checkbox: saving a login is the consent (user, 2026-12-11, #151). Then **저장** (primary, off until every field is filled; "저장 중…" while it saves, which takes a few seconds on Windows) and 취소 (text). One row open at a time. Fields always start empty.
- 지우기 turns the row's right side into "지울까요?" with **지우기** (text, `--danger`) and 취소 (text).
- "+ 직접 추가" (text button) under each part opens the same fields with 이름 (mono, uppercase) and 설명 above them.
- Errors sit under the fields in `--danger` (Small). The whole tab's error (store unreadable or locked, or not available on this system) is the empty-state of 5.7 at the top, and the rows below still show.

### 5.9 Icons (#217)

One set, drawn in `src/ui/shared/icon.tsx`: 16 px, one 1.5 px line with round ends, `currentColor`, no fill. Each has the word it stands for as its tooltip and its accessible label, so nothing is lost by pointing at it or hearing it.

| Icon | Word | Where |
|---|---|---|
| Arrow out of a box | 열기, 가입 | 키 |
| Pencil | 바꾸기; 이름 변경 | 키; before the word in the ⋯ menu of 계정 |
| Bin | 지우기; 제거 | 키; before the word in the ⋯ menu of 계정 |
| Check | 저장됨, 연결됨, 설치됨, 됨, 복사됨 | all tabs |
| Empty ring | 아직 안 됨 | parts lists of 설치 |
| Turning arrow | 새로고침 with the time of the last check; 다시 확인 | the foot of 계정; of 설치 |
| Chevron down, up | 펼치기, 접기 | 설치 |
| Ticket | 초기화 쿠폰, with until when (5.3) | the meta line of 계정 |

An icon button is 28 px square, round, no border, `--muted`; hover `--panel` and `--text`; the focus ring of every button. The main actions stay words: 입력, 연결, 설치, 로그인, 사용, 주소 복사, 코드 복사, and every confirmation.

## 6. Motion

150–260 ms, ease-out, opacity and transform only. Tab change: content fades 150 ms. Step done: check draws in 200 ms, connector fills top to bottom 200 ms. No bouncing, no looping animation except the running ring and the turning arrow while a check runs (still with `prefers-reduced-motion`).

## 7. Layout

The page itself never scrolls (user, 2026-12-14, #213). It is three stacked parts as high as the window: the header, the open tab's scroll area, and the tab's foot where it has one (the bottom row of 5.3, the summary bar of 5.6; the 키 tab has none). Only the middle part scrolls (it is the containing block of everything placed inside it, so nothing can make the page itself taller than the window), with no bounce at its ends, so the header and the foot do not move by a pixel. The foot has `--bg`, a hairline over the whole width like the header's, and the content's side padding. Room for the scroll bar is always kept, and the header and foot keep the same room, so all three share both edges. (A sticky bar inside the page was pushed up by the page's bottom padding at the end of the scroll.)

Window minimum 480 × 560 (shell). Content max width 1040 px, side padding 32 px (20 px under 560 px). Page top 40 px. Vertical rhythm 8 / 16 / 24 / 40 / 64.

## 8. Logo and icons

**Chosen (user, 2026-11-06): concept 1** in `assets/brand/concepts/concept-1.png` (git-ignored): a black rounded-square tile holding a white horizontal pill track with a black circular knob on the right. Use it everywhere:

- App icon and macOS icon: the tile as is.
- Inside the page: nowhere. The title bar carries it (5.1).
- Tray: the tile at 16–32 px. Light taskbar: black tile. Dark taskbar: inverted (white tile, black track, white knob).
- Redraw on a 24 px grid; the generated image has jagged edges and is a reference only.

Concept: the theme toggle is the brand. The mark is a pill switch — a white rounded track with a black knob on the right, on the black tile — reading as "switch" at any size and matching the theme toggle. Two variants: knob left and knob right are the same mark mirrored, used for an optional hover animation.

Geometry on the 24 px grid (`assets/brand/logo.svg`): tile 0,0,24,24 rx 5; track x=3 y=8 w=18 h=8 rx=4; knob cx=17 cy=12 r=3, concentric with the track's right cap. The track stays centered and the knob concentric at every size. Small sizes are placed on whole pixels by hand, in pixels of that size (the rest scale from the grid and round):

| Size | Tile rx | Track x, y, w, h | Knob cx, cy, r |
|---|---|---|---|
| 16 | 3 | 2, 5, 12, 6 | 11, 8, 2 |
| 20 | 4 | 2, 6, 16, 8 | 14, 10, 3 |
| 32 | 7 | 4, 10, 24, 12 | 22, 16, 4 |

The macOS icon sits on Apple's icon grid: the tile takes 824 of 1024 px, on a clear background. The menu bar template is the same mark in alpha only, with the track as a hole.

Process:

1. Explore the concept with GPT image generation through Codex (`codex exec`, built-in `image_gen`). This uses the user's ChatGPT subscription; ask the user before each run. Use the result only to choose direction.
2. Redraw the chosen mark by hand as SVG on a 24 px grid. A generated raster is not usable at 16 px.
3. Export with `npm run build:icons`: app icon (black tile, white track, black knob), ICO sizes 16–256 with hand-checked 16 and 24 px, tray icons with a black tile (light taskbar) and inverted, white tile, black track, white knob (dark taskbar), macOS icon and menu bar template. File list in SPEC §6.

Prompt draft for step 1 (English, no brand names):

> Minimal monochrome app icon for a desktop utility that switches between accounts. A single rounded pill-shaped toggle switch, black track, off-white circular knob, flat vector, no gradient, no shadow, no text, centered on a white square, Swiss modernist style, high contrast, works at 16 pixels.
