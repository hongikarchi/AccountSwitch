# AccountSwitch

Claude Code와 Codex CLI(ChatGPT)의 **구독 계정을 여러 개** 등록해 두고, 각 계정의 로그인 상태와 사용량(5시간·7일, Claude는 Fable 같은 모델별 주간 한도까지)을 한 화면에서 보고, 터미널·VS Code가 쓸 계정을 바꾸는 Windows·macOS 프로그램입니다. Windows에서는 새 PC를 Claude Code로 모델링할 수 있게 준비해 주고, 고른 폴더를 Paseo나 터미널에서 바로 열어 줍니다.

> 상태: 초기 개발 중(0.3). 계정 추가·로그인·이름 변경·순서 바꾸기·제거, 사용량 보기, "사용"으로 고른 계정을 터미널·VS Code의 기본 로그인으로 바꾸기, 사용량 기준 자동 전환, 자동 업데이트가 됩니다. Windows에는 설치 마법사와 Paseo 열기·터미널 열기 버튼이 더해졌습니다.

## 화면

- 위쪽에 **계정**과 **설치** 탭이 있습니다. Mac의 설치 탭에는 기본 프로그램, Claude Code, GPT, Paseo, "AI 작업 설정"이 있고, Rhino와 Blender 묶음은 아직 Windows에만 있습니다.
- 서비스(Claude·ChatGPT)마다 계정 목록이 있고, 각 계정 아래에 사용량 막대가 붙습니다. 화면은 흑백이고, 색은 서비스 구분(Claude 주황, ChatGPT 초록)과 오류·한도(빨강)에만 씁니다. 사용량은 한도에 닿으면 빨갛게 바뀝니다.
- 계정 줄을 끌어다 다른 계정 위에 놓으면 순서가 바뀝니다("기본 계정" 포함). 순서는 서비스별로 `profiles.json`에 저장됩니다.
- 계정의 "사용"으로 기본 로그인을 바꾸고, `⋯` 메뉴에서 이름 변경·로그인·로그아웃·제거를 합니다(메뉴 항목은 모든 계정에 같고, 쓸 수 없는 항목은 비활성이며 그 이유가 메뉴 아래에 나옵니다). 로그인이 풀린 계정에는 "사용" 대신 "로그인" 버튼이 나옵니다.
- 화면 아래에서 자동 전환을 켜고 끄며, 오른쪽 위 토글로 테마(라이트·다크)를 고릅니다.

## 설치 탭

이 PC에 무엇이 있는지 확인하고, 없는 것을 차례대로 설치합니다. **버튼을 누르기 전에는 아무것도 설치하지 않습니다.** 처음 켰을 때 Claude Code가 없으면 이 탭이 먼저 열리고, 이미 쓰던 분에게는 저절로 열리지 않습니다.

- **이미 세팅했어요 (점검만)**: 확인만 하고 아무것도 바꾸지 않습니다.
- 목록의 각 줄에는 이름, 상태, **설치** 버튼만 보입니다. 설명은 묶음을 펼쳤을 때만 보입니다. 설치 버튼을 누르면 그 항목을 바로 설치하고, 그 항목에 먼저 필요한 것이 없으면 함께 설치합니다.
- 화면 아래 **전체 설치**를 누르면 기본 프로그램과, 내가 고른 프로그램(또는 이미 깔려 있는 프로그램)에 필요한 것 중 없는 것을 한 번에 설치합니다. 고르지 않은 프로그램은 설치하지 않습니다. 예를 들어 GPT를 고르지 않으면 Codex CLI는 설치하지 않습니다. 쓰는 프로그램을 아직 모르면 먼저 프로그램을 고르는 화면으로 안내합니다. Rhino 8처럼 직접 설치해야 하는 것은 링크로 안내합니다.
- 이미 설치된 항목은 목록마다 "설치된 항목 N개" 한 줄로 접힙니다. **펼치기**를 누르면 하나씩 보입니다. 없는 항목, 실패한 항목, 버전이 다른 항목은 접히지 않습니다.
- **자동으로 설정해 주세요**: 쓰는 프로그램(Claude Code, GPT, Rhino, Blender)을 고르고 "다음"을 누르면, 기본 프로그램과 고른 프로그램에 필요한 것 중 없는 것만 차례대로 설치합니다. Claude Code나 GPT 중 하나는 꼭 골라야 합니다.

| 묶음 | 항목 |
|---|---|
| 기본 | Git, GitHub CLI(gh), Node.js(최신 LTS), uv, Python 3.13, 터미널 기본 설정, Python 기본·지도(GIS)·3D 패키지 |
| Claude Code | Claude Code |
| GPT | Codex CLI |
| Rhino | Rhino 8은 직접 설치하고, 플러그인과 Claude Code·GPT 연결(rhinomcp, Cordyceps)을 설치합니다 |
| Blender | Blender 5.2.3, 애드온, Claude Code·GPT 연결(blender-mcp) |
| Paseo | Paseo (내 계정용 설치), 창을 닫아도 계속 실행 |
| Slack (Windows·Mac) | Slack 프로그램(사람이 슬랙을 보는 데스크톱 프로그램. 이미 있으면 그대로 둡니다), Claude Code에 슬랙 연결(Slack 공식 플러그인). PC 전체에서 워크스페이스 하나를 쓸 때 맞습니다. 슬랙 로그인은 직접 한 번 합니다(아래) |
| AI 작업 설정 (Windows·Mac) | Claude·GPT·Paseo로 일하는 전체 규칙, Claude 설정, 스킬 16개(아래), Paseo 설정 |

- **Mac에서는** 같은 항목을 Mac 방식으로 설치합니다. Homebrew를 쓰지 않고 각 프로그램의 공식 배포처에서 바로 받아, 관리자 암호 없이 내 계정 폴더에만 넣습니다. Apple 칩 Mac, macOS 13 이상에서 됩니다.

  | 항목 | Mac에서 설치하는 방법 | 들어가는 곳 |
  |---|---|---|
  | Git | Apple의 개발자 도구 설치 창을 띄웁니다. 그 창에서 "설치"를 누르고, 끝나면 "다시 확인"을 누릅니다 | Apple이 정한 곳 |
  | GitHub CLI(gh) | GitHub의 공식 배포 파일 | `~/.local/bin` |
  | Node.js | nodejs.org의 최신 LTS | `~/.local/node` |
  | uv | 공식 설치 스크립트 | `~/.local/bin` |
  | Python 3.13 | uv로 설치합니다. 원래 있던 `python3`는 그대로 두고 `python3.13`만 더합니다 | `~/.local/bin` |
  | Python 패키지 | uv로 그 Python 3.13에 넣습니다 | 그 Python 안 |
  | 터미널 기본 설정 | 새 터미널이 위 프로그램을 찾도록 `~/.zshrc`에 경로 한 줄을 넣습니다. 이미 있으면 다시 넣지 않고, 바꾸기 전에 백업합니다 | `~/.zshrc` |
  | Claude Code | 공식 설치 스크립트 | `~/.local/bin` |
  | Codex CLI | npm | `~/.local/bin` |
  | Paseo | 공식 설치 파일(dmg)에서 앱을 꺼내 넣습니다 | `~/Applications` |
  | Slack 프로그램 | Slack의 공식 설치 파일(dmg)을 받아, Slack의 서명과 Apple의 확인(공증)이 맞는지 본 뒤 앱을 꺼내 넣습니다 | `~/Applications` |

  - 이미 깔려 있는 프로그램은 어디서 깔았든(Homebrew 포함) 그대로 두고 다시 설치하지 않습니다.
  - 받은 파일은 배포처가 밝힌 SHA-256과 맞는지 확인한 뒤에만 씁니다. Slack 프로그램만 예외입니다. Slack은 그 값을 공개하지 않아서, 대신 파일에 붙은 Slack의 서명과 Apple의 확인(공증)을 Mac의 기본 도구로 검사하고, 맞지 않으면 열지 않습니다.
  - 설치하는 중에 앱을 끝내려 하면 먼저 물어봅니다.
  - Mac에서는 설치 탭이 저절로 열리지 않습니다. 설치 탭을 직접 누르세요.
- **AI 작업 설정**은 버튼을 눌러야 넣고, 넣기 전에 무엇을 할지 표로 보여 줍니다. 따로 입력할 것은 없습니다.
  - **방식**을 고릅니다. "채워 넣기"는 이미 있는 것은 두고 없는 것만 넣고, "바꾸기"는 우리 설정으로 맞춥니다.
  - 전역 규칙(`~/.claude/CLAUDE.md`, GPT가 있으면 `~/.codex/AGENTS.md`)은 파일 전체를 우리 것으로 바꿉니다. Rhino 안내처럼 AccountSwitch가 넣은 구간은 그대로 남습니다.
  - Claude 설정(`settings.json`)은 우리 설정에 있는 키만 다루고, 권한 허용 목록·훅·다른 플러그인은 그대로 둡니다.
  - 들어가는 스킬은 다음과 같습니다.
    - 일하는 방식: paseo-workflow(작업마다 탭 나누기), progress-report(진행 상황 표), ui-review(화면 점검)
    - 슬랙: slack-in-project(프로젝트의 슬랙 봇 만들기와 연결 순서, 슬랙에서 할 수 있는 일과 꼭 지킬 것, 알림 채널 만들기. 채널과 정리 방식은 프로젝트마다 그 저장소의 `SLACK.md` 파일에 적습니다)
    - 캘린더: calendar-in-project(구글 캘린더에 일정 넣기와 읽기. 넣기 전에 일정 내용과 넣을 캘린더를 보여 주고 확인받습니다. 다른 사람에게 초대나 알림을 보내지 않습니다. 연결은 claude.ai 설정의 커넥터에서 사용자가 한 번 하고, 넣을 캘린더는 프로젝트마다 그 저장소의 `CALENDAR.md` 파일에 적습니다)
    - Figma와 PDF: figma-to-pdf(Figma 페이지를 PDF 하나로), compress-pdf(PDF 가볍게), print-check(인쇄 전 점검)
    - Figma 메모: talk-to-figma(회의 녹음과 메모를 Figma에 정리), prompt-in-figma(Figma에 적힌 메모 처리)
    - 도면과 연결: dwg-to-figma(CAD 도면을 Figma 칸에), link-to-figma(공유 폴더 그림을 Figma에 연결), link-figma-and-html(Figma와 웹 페이지 맞추기)
    - 그 밖: media-to-web(웹용 그림·영상 가볍게), code-to-kakao(바뀐 내용을 카톡 메모로), output-to-server(결과물을 날짜 이름으로 서버에)
    - print-check, link-to-figma, dwg-to-figma, link-figma-and-html, talk-to-figma, prompt-in-figma의 Figma 쪽 스크립트는 아직 실제 Figma 파일에서 돌려 보지 않았습니다.
  - 스킬은 우리가 넣은 뒤 고치지 않았으면 새 버전으로 바꾸고, 직접 고쳤거나 다른 곳에서 온 같은 이름의 스킬은 "바꾸기"를 고르기 전에는 그대로 둡니다.
  - Paseo 설정은 Paseo 명령으로 넣고, 휴대폰 연결은 꺼진 채로 넣습니다.
  - 바꾸는 파일은 모두 먼저 `~/.claude/backups/accountswitch-ai-settings-<시각>/`에 백업합니다. 표의 줄마다 "내 것 유지"로 돌려 둘 수도 있습니다.
- **기본은 최신 버전입니다.** 새 버전이 무언가를 깨뜨린다고 알려진 경우에만 버전을 고정합니다. 지금 고정된 것은 Python 3.13과 Blender 묶음뿐입니다. Node.js는 최신 LTS를 받고, 이미 22 이상이 있으면 그대로 둡니다. winget이 안 될 때 받는 Git·GitHub CLI·Node.js 설치 파일도, 설치하는 그때 공식 사이트에서 최신 버전과 그 공식 해시를 읽어 확인한 뒤 실행합니다.
- **rhinomcp는 Rhino 플러그인 버전을 저절로 따라갑니다.** 플러그인과 Claude Code·GPT 연결은 서로 같은 버전이어야 하는데, Rhino는 플러그인을 스스로 업데이트합니다. 그래서 연결에는 버전을 적지 않고, 켜질 때마다 PC에 깔린 플러그인 버전을 읽어 그 버전으로 실행하는 작은 실행기(`%LOCALAPPDATA%\AccountSwitch\mcp\rhinomcp-launch.py`)를 등록합니다. 그 버전이 아직 PyPI에 없으면 받을 수 있는 가장 새 버전으로 실행합니다. 0.3.5까지 버전을 적어 등록한 PC는 점검에서 "버전 다름"으로 보이니, 한 번 눌러서 다시 등록하면 됩니다.
- **이미 있는 프로그램은 건드리지 않습니다.** 다른 버전이 있으면 "버전 다름"으로 알려 주고 그대로 둡니다. Claude Code 연결을 다시 등록하는 일과, 점검만 모드에서 다른 버전의 Blender 옆에 설치하는 일은 먼저 물어봅니다. winget으로 Blender를 설치하면 다른 버전이 지워질 수 있어 경고합니다.
- **로그인 정보를 읽거나 쓰지 않습니다.** `~/.claude.json`에 쓰는 일은 계정 전환과 겹치지 않게 하나씩 실행합니다.
- **받는 곳**: winget, 각 프로젝트의 공식 주소, npm, PyPI만 씁니다. 버전을 고정한 설치 파일은 공개된 해시로 확인한 뒤 실행합니다.
- **켜면 바로 연결됩니다.** Rhino를 켜면 `mcpstart`가 저절로 실행되고, Blender를 켜면 "Connect to Claude"를 누르지 않아도 연결이 시작됩니다. Grasshopper 연결(Cordyceps)은 Grasshopper를 열고 캔버스에 **Cordyceps 컴포넌트를 직접 놓아야** 켜집니다. **Rhino → Grasshopper·Cordyceps → Paseo 열기(또는 터미널 열기)** 순서로 하면 바로 연결됩니다. Claude를 먼저 열었다면 Claude Code에서 `/mcp`를 입력해 cordyceps를 다시 연결하세요(GPT는 새로 여세요). cordyceps 옆에 ✗가 없으면 연결된 것입니다. 설치할 때 이미 열려 있던 Rhino나 Blender는 한 번 닫았다 다시 켜면 됩니다.
- **Rhino 파일이 읽기 전용으로 열리던 문제를 막습니다.** rhinomcp의 작은 아이콘 프로그램이 Rhino로 연 .3dm 파일을 붙잡아 저장을 막았습니다. 이제 Rhino가 켜질 때 그 아이콘 프로그램을 닫습니다. Claude·GPT 연결은 그대로입니다. Rhino가 켜진 뒤 `mcpstart`나 `mcpwindow`를 직접 입력하면 같은 문제가 다시 생기니, 연결이 끊기면 Rhino를 껐다가 다시 켜세요. 0.3.8 이전에 "Rhino 설정"을 한 PC는 설치 탭에서 한 번 더 실행하면 됩니다.
- **Slack 프로그램도 버튼으로 설치합니다.** 설치 탭 Slack 묶음의 "Slack 프로그램"은 사람이 슬랙을 보는 데스크톱 프로그램입니다. Claude가 슬랙을 읽고 쓰는 데에는 필요 없습니다. 이미 깔려 있으면(Microsoft Store나 Mac App Store에서 받은 것 포함) "설치됨"으로 보이고 건드리지 않습니다. Windows에서는 winget으로 내 계정에만 설치하고, winget을 쓸 수 없는 PC에서는 Slack 공식 내려받기 페이지 링크를 보여 줍니다. 설치한 뒤 Slack을 저절로 켜지 않고, 켜져 있는 Slack을 끄지도 않습니다. Slack 프로그램이 이미 있다고 해서 "전체 설치"가 아래의 슬랙 연결까지 넣지는 않습니다. 실제 PC와 Mac에서의 설치는 아직 해 보지 않았습니다(테스트로만 확인).
- **슬랙 연결은 버튼으로 넣고, 로그인은 직접 한 번 합니다.** 설치 탭의 "Slack 연결 (Claude Code)"은 Slack이 만든 공식 플러그인을 Claude Code에 설치합니다. 그 뒤에 할 일은 이렇습니다.
  1. 터미널 열기로 Claude Code를 엽니다(Paseo 탭이 아니라 터미널이어야 로그인 창이 열립니다).
  2. `/mcp`를 입력하고 slack을 골라 로그인을 누릅니다.
  3. 열리는 브라우저에서 쓸 슬랙 워크스페이스를 고르고 "허용"을 누릅니다. 관리자 승인이 필요하다고 나오면 워크스페이스 관리자가 슬랙의 관리자 메뉴 → 앱 → Claude를 승인한 뒤 다시 합니다.

  한 번 하면 Paseo 안의 Claude Code도 같은 로그인을 씁니다. 알아 둘 점:
  - 이 버튼의 연결은 PC 전체에서 워크스페이스 하나입니다. 다른 워크스페이스로 바꾸려면 `/mcp` → slack → 로그인 지우기 → 다시 로그인하며 그 워크스페이스를 고릅니다.
  - **프로젝트마다 슬랙 워크스페이스가 다르면 봇을 씁니다(0.3.16부터).** 그 프로젝트 폴더에서 Claude에게 "슬랙 봇 만들어줘"라고 하세요. Claude가 그 워크스페이스에 봇이 들어 있는 슬랙 앱을 만들고, 그 뒤로 Claude가 쓰는 글은 내 이름이 아니라 봇 이름("Claude Bot", 프로젝트에서 바꿀 수 있습니다)으로 올라갑니다.
    - 봇은 자기가 올린 글을 바로 고치고 지웁니다. 글을 고치려고 슬랙 웹 화면에 로그인할 필요가 없고, 연결에 로그인할 일도 없습니다.
    - 직접 할 일은 처음 한 번뿐입니다. Paseo 브라우저에서 슬랙에 로그인하는 것, Claude가 보여 주는 "할 일 목록"에 "네"라고 하는 것, 그리고 비공개 채널이 있으면 거기에 봇을 초대하는 것입니다.
    - 봇은 넣어 준 채널만 읽고 씁니다. 개인 메시지는 볼 수 없고, 글 검색은 못 합니다.
    - 봇의 비밀 값(토큰)은 채팅, 문서, 이슈, 기록 어디에도 나오지 않습니다. 스킬의 전달 프로그램이 슬랙 화면에서 이 PC의 보관 장소(Mac은 키체인, Windows는 내 계정만 풀 수 있게 암호화한 파일)로 바로 옮깁니다. 저장소 폴더 안에는 두지 않습니다. PC마다 한 번씩 옮겨야 합니다.
    - **채널 현황판.** 프로젝트가 원하는 채널에는 봇이 그 채널의 캔버스(채널에 붙는 문서 한 장)를 현황판으로 만듭니다. 열려 있는 주제, 직접 할 일(체크 목록), 정해야 할 것 세 가지만 둡니다. "슬랙 정리해줘"나 "현황판 갱신"이라고 할 때만 고칩니다. 사람이 체크한 칸은 끝난 것으로 보고 되돌리지 않고, 사람이 직접 적은 내용은 지우지 않습니다. 현황판을 쓰지 않겠다고 하면 만들지 않습니다. 이미 봇을 넣은 프로젝트는 캔버스 권한을 한 번 더해야 합니다(Claude가 하고, "네" 한 번이 필요합니다). 아직 실제 슬랙에서 해 보지 않았고, 무료 슬랙에서 되는지는 Slack 문서끼리 말이 달라 첫 실행에서 확인됩니다.
    - 이미 아래 방식(내 이름으로 로그인)으로 연결한 프로젝트는 "봇으로 옮겨줘"라고 하면 됩니다. 쓰던 슬랙 앱에 봇을 더하고, Claude가 예전에 내 이름으로 올린 글을 봇 이름으로 다시 올린 뒤 예전 글을 지웁니다. 다른 사람의 글이나 댓글이 들어 있는 주제는 건드리지 않고 그대로 둡니다. 옮기기를 시작해 앱에 봇을 넣는 순간부터 예전 로그인 연결은 쓰지 않고, 봇이 읽기와 쓰기를 맡습니다.
    - Mac의 실제 무료 슬랙에서, 이미 연결했던 프로젝트 두 곳을 봇으로 끝까지 옮겨 봤습니다(봇 넣기, 토큰 옮기기, 채널 들어가기, 글 올리고 고치고 지우기, 예전 연결 지우기). 그중 한 곳에서는 예전 글 32개(주제 11개)를 봇 글로 옮겼습니다. 슬랙 앱이 아예 없는 프로젝트에서 처음부터 만드는 것, 다른 PC로 토큰을 옮기는 것, Windows에서의 전체 순서는 아직 해 보지 않았습니다.
  - **봇 대신 내 이름으로 연결하는 방식**도 남아 있습니다. 이 버튼 대신 그 프로젝트 폴더에서 Claude에게 "슬랙 연결해줘"라고 하세요. Claude가 거의 전부 대신 합니다: 그 워크스페이스에 슬랙 앱을 만들고, 그 프로젝트 폴더에 연결을 등록하고, 로그인 승인까지 합니다. 직접 할 일은 두 가지입니다. Paseo 브라우저에서 슬랙에 로그인하는 것(비밀번호는 Claude가 입력하지 않습니다), 그리고 시작할 때 Claude가 보여 주는 "할 일 목록"에 "네"라고 하는 것입니다. 그 목록에는 로그인 승인 때 슬랙이 요청하는 권한이 앱에 적은 것보다 많다는 안내도 들어 있습니다. 앱의 비밀 값(Client Secret)은 Claude가 화면에 띄우거나 채팅에 적지 않습니다. 스킬에 들어 있는 작은 전달 프로그램이 이 PC 안에서만, 딱 한 번, 슬랙 페이지에서 Claude Code로 값을 넘기고 끝납니다(파일이나 기록에 남기지 않습니다). 그렇게 안전하게 넘길 수 없으면 터미널에 직접 붙여 넣도록 안내합니다. 이렇게 연결한 프로젝트는 위 버튼의 연결을 쓰지 않고, 그 프로젝트의 Paseo 작업 탭에서도 같은 연결이 보입니다. Mac의 실제 무료 슬랙에서 이 순서 전체와 글 읽기·쓰기·그림 읽기, 그리고 저장소 두 개가 서로 다른 워크스페이스에 동시에 연결되는 것을 확인했습니다. Windows에서는 아직 해 보지 않았고, 스킬에 넣은 전달 프로그램 자체도 실제 연결에서는 아직 써 보지 않았습니다(테스트로만 확인).
  - 계정을 바꿔도("사용") 슬랙 로그인과 봇의 비밀 값은 그대로 남습니다.
  - AccountSwitch는 슬랙 로그인 정보를 읽지도 저장하지도 않습니다. 그래서 설치 탭은 "설치됨"까지만 알고, 로그인했는지는 Claude Code의 `/mcp`에서 봅니다.
  - 내 이름으로 연결하는 방식에서는 Claude가 올리는 글이 내 이름으로 올라가고, 슬랙이 "Sent using Claude"라는 줄을 붙입니다. 이 방식의 도구로는 올린 글을 고치거나 지울 수 없어서, Claude는 올리기 전에 내용을 보여 주고 확인을 받습니다.
  - GPT(Codex CLI)는 아직 슬랙이 연결을 지원하지 않아 항목이 없습니다.
  - 무료 슬랙에서는 최근 90일 글만 보입니다.
- **브라우저 일은 Paseo 안의 브라우저로 먼저 합니다.** AI 작업 설정의 전체 규칙에 들어 있습니다. Paseo 안에서 일할 때 Claude는 Paseo에 들어 있는 브라우저를 쓰고, 그것으로 아예 안 될 때만 이유를 말한 뒤 다른 브라우저 도구를 씁니다. 따로 깔린 브라우저 도구가 "나를 먼저 쓰라"고 적어 두었더라도 Paseo 안에서는 이 규칙이 이깁니다. 로그인이 필요한 사이트면 Claude가 Paseo 브라우저에 로그인 화면을 열고, 거기서 직접 한 번 로그인합니다. 다른 브라우저에 이미 로그인되어 있다는 것은 다른 도구를 쓸 이유가 아닙니다. Paseo 데스크톱 앱이 켜져 있어야 하고, 구글 계정 로그인이나 패스키가 되는지는 아직 확인하지 못했습니다.
- **GitHub 로그인은 처음 한 번 직접 합니다.** 마법사는 GitHub CLI(`gh`)를 설치만 하고 로그인은 하지 않습니다. 터미널 열기로 연 Claude 창에서 `! gh auth login --web --git-protocol https`를 입력하면 한 번만 쓰는 코드가 나오고 브라우저가 열립니다. 그 코드를 넣고 승인하면 끝이고, 그 뒤로는 Claude에게 "GitHub에 올려 줘"라고 부탁하면 됩니다.
- **Blender 연결**은 자료를 개발사로 보내는 기능(텔레메트리)을 꺼 둔 채로 설치합니다. 켜 두면 프롬프트·코드·스크린샷이 전송될 수 있기 때문입니다.
- 권한 확인 창이 뜨면 "예"를 누르세요. 실패한 항목은 다시 시도·건너뛰기·로그 보기를 할 수 있고, 로그는 데이터 폴더의 `logs\setup-날짜.log`에 있습니다. 설치 중에 프로그램을 끝내려 하면 먼저 물어봅니다.
- **Claude Code가 갑자기 사라졌다면** 업데이트가 중간에 멈춘 것일 수 있습니다. Claude Code는 스스로 업데이트하는데, 그때 Claude가 꺼지면(창을 닫는 등) `claude.exe`가 빠진 채로 남습니다(Claude Code의 알려진 문제, anthropics/claude-code#105554). 이때 계정 탭은 계정을 그대로 보여 주고 "Claude Code 업데이트가 중간에 멈췄어요"와 **고치기**를 띄웁니다. 고치기는 이미 받아 둔 새 버전을 제자리에 넣을 뿐이라 금방 끝나고, 로그인은 건드리지 않습니다. 설치 탭의 Claude Code 설치도 같은 일을 합니다.

## Paseo 열기, 터미널 열기 (Windows)

계정 탭 아래쪽, 새로고침 왼쪽에 두 버튼이 있습니다.

- **Paseo 열기**: 폴더를 고르면 그 폴더를 Paseo 목록에 넣고 Paseo 창을 앞으로 띄웁니다. Paseo가 꺼져 있으면 켭니다.
  - 그 폴더에서 쓰던 대화가 있으면 그 대화로 갑니다.
  - 처음 여는 폴더라면 Paseo 왼쪽 목록에서 그 폴더를 누르고, 탭 옆의 **+**를 눌러 새 대화를 시작하세요.
  - Claude인지 GPT인지, 어떤 모델인지는 Paseo 대화 창에서 고릅니다. Paseo가 마지막 선택을 기억합니다.
  - Paseo가 없으면 "Paseo를 먼저 설치해야 해요"라는 안내와 **설치 탭으로** 버튼이 나옵니다.
- **터미널 열기**: Claude와 GPT 중 하나를 고르고(하나만 깔려 있으면 묻지 않습니다) 폴더를 고르면, 그 폴더에서 `cmd` 창이 열리고 Claude Code나 Codex CLI가 시작됩니다. `cd`를 칠 필요가 없고, "사용" 중인 계정으로 실행되며, 프로그램을 끝내도 창은 남습니다.

- `\\서버\폴더` 같은 네트워크 경로에서는 열 수 없습니다. 드라이브 문자로 연결한 폴더를 고르세요.
- 터미널 창에는 `ANTHROPIC_API_KEY`, `OPENAI_API_KEY` 같은 환경 변수가 전달되지 않습니다. 구독 계정으로만 실행합니다.
- **Paseo 방식으로 일하기**: 아직 Paseo 방식(관제탑 하나와 할 일마다 작업 공간 하나)으로 세팅되지 않은 git 저장소에서 처음 무언가를 부탁하면, AI가 브랜치 접두어(브랜치 이름 앞에 붙는 말. 저장소 이름을 먼저 권합니다), 작업을 합치는 방식, 할 일을 GitHub 이슈로 관리할지, 백업 폴더를 묻고 세팅한 뒤 부탁한 일을 합니다. 접두어는 그 프로젝트에만 적히고, 세팅하지 않은 프로젝트에서는 저장소 이름을 씁니다. 세팅한 뒤에는 작업 공간을 지울 때 git에 없는 결과물이 백업 폴더로 먼저 복사되고, 복사에 실패하면 작업 폴더가 지워지지 않고 남습니다. AI 작업 설정을 넣은 PC에서 그렇습니다.

## 어떻게 동작하나

- 계정 하나 = 공식 CLI의 설정 폴더 하나입니다. Claude는 `CLAUDE_CONFIG_DIR`, Codex는 `CODEX_HOME`으로 그 폴더를 지정해 **공식 CLI가 직접** 로그인·토큰 저장을 합니다. 이 앱은 비밀번호나 토큰을 따로 저장하지 않습니다.
- "기본 계정"은 원래 쓰던 `~/.claude`·`~/.codex` 로그인입니다.
- 계정 데이터 폴더는 Windows `%LOCALAPPDATA%\AccountSwitch`, macOS `~/Library/Application Support/AccountSwitch`입니다. 계정 목록(이름·ID)은 그 안의 `profiles\profiles.json`, 추가한 계정의 CLI 폴더는 `profiles\<ID>\`입니다.
- 프로그램은 자기 창과 트레이(macOS는 메뉴 막대) 아이콘을 가진 작은 프로그램(Windows: C#·WebView2, macOS: Swift·WKWebView)이고, 안에서 앱 서버(`AccountSwitch-engine`)를 창 없이 실행합니다. 화면과 기능은 이 서버가 두 OS에 똑같이 제공합니다. 서버는 `127.0.0.1`에서만 열리고, 실행할 때 만든 일회용 토큰으로 로그인한 창만 API를 쓸 수 있습니다.

## 기본 로그인 전환

계정의 "사용"을 누르면 그 계정의 로그인이 `~/.claude`·`~/.codex`로 옮겨져, 터미널·VS Code에서 따로 설정하지 않아도 그 계정이 쓰입니다.

- **로그인만 옮깁니다.** Claude는 `~/.claude/.credentials.json`의 `claudeAiOauth`와 `~/.claude.json`의 `oauthAccount`·그 계정에 대한 캐시(사용량·모델·조직 설정 등), Codex는 `~/.codex/auth.json`만 바꿉니다. 설정·이력·MCP 로그인 등 다른 내용은 그대로입니다.
- **복사하지 않고 옮깁니다.** 로그인 토큰은 쓸 때마다 새로 바뀌므로 한 로그인이 두 곳에 있으면 한쪽이 끊깁니다. 바꿀 때마다 지금 들어 있는 로그인(그동안 갱신된 것)을 원래 계정 폴더에 되돌려 놓고 고른 계정을 넣습니다. 원래 쓰던 로그인은 `profiles\default-<서비스>\`에 있다가 "기본 계정"을 다시 "사용"하면 돌아옵니다.
- **처음 바꿀 때의 원래 로그인**은 `profiles\original-<서비스>\`에 한 번 그대로 보관합니다(손으로 되살릴 때용, 이후 덮어쓰지 않음).
- **CLI가 켜져 있어도 바꿀 수 있습니다.** Claude Code가 토큰을 갱신할 때 쓰는 잠금(`~/.claude/.oauth_refresh.lock`, `~/.claude.lock`, `~/.claude.json.lock`)을 같이 잡고 바꾸므로, 켜져 있는 Claude Code가 이전 계정의 토큰을 다시 써 넣지 않고 다음 메시지부터 새 계정을 씁니다. Codex는 토큰을 갱신하기 전에 `auth.json`을 다시 읽어 계정이 바뀌었으면 갱신하지 않습니다(다만 Codex가 갱신 요청을 보내는 몇 초 사이에 바꾸면 이전 계정 토큰이 다시 써질 수 있고, 그때는 그 계정에 다시 로그인하면 됩니다). 켜져 있는 Codex는 다시 시작하면 새 계정을 씁니다.
- 앱 밖(터미널)에서 다른 계정으로 로그인해 두었다면, 그 로그인은 원래 주인 폴더를 덮지 않고 `profiles\set-aside-<서비스>-<시각>\`에 따로 둡니다.
- 모든 계정은 다시 로그인할 수 있습니다. 사용 중인 계정은 그 자리(`~/.claude`·`~/.codex`)에서 다시 로그인합니다. 사용 중인 계정은 로그아웃·제거를 할 수 없으니 먼저 다른 계정으로 바꾸세요. 제거는 로그아웃한 계정만 됩니다. "기본 계정"(처음부터 있던 로그인)도 사용 중이 아니고 로그아웃되어 있으면 제거할 수 있고, 제거하면 다시 생기지 않으며 프로그램을 지울 때 되돌리는 대상에서도 빠집니다.
- **Claude 로그인에는 수명이 있습니다.** 최근 Claude Code는 로그인마다 끝나는 날(`refreshTokenExpiresAt`, 로그인 후 약 2~3주)을 정하고, 갱신해도 이 날은 늦춰지지 않습니다. 그날이 지나면 Claude Code가 로그인을 지우므로 다시 로그인해야 합니다. 끝나기 3일 전부터 계정 이름 아래에 "MM.DD 로그인 만료"가 표시됩니다.
- Codex가 로그인을 시스템 자격 증명 저장소에 두도록 설정돼 있으면(`cli_auth_credentials_store`가 `file`이 아님) 바꾸지 않습니다.
- 이전 버전에서 "사용"으로 골라 둔 계정은 실제 기본 로그인을 바꾸지 않았으므로, 처음 실행할 때 "기본 계정"으로 돌아갑니다.
- **macOS**: Claude Code는 로그인을 파일이 아니라 로그인 키체인에 둡니다(`~/.claude`는 `Claude Code-credentials`, 계정 폴더는 그 뒤에 폴더 경로 SHA-256의 앞 8자리가 붙은 항목). 앱은 Claude Code처럼 `/usr/bin/security`로 그 항목의 `claudeAiOauth`만 옮기므로 키체인 허용 창이 뜨지 않습니다. 켜져 있는 Claude Code는 키체인 값을 잠시 기억하므로 30초쯤 뒤부터 새 계정을 씁니다. 원래 로그인 보관용 폴더(`default-*`, `original-*`, `set-aside-*`)도 각자의 키체인 항목을 가집니다.

## 자동 전환 (기본 꺼짐)

화면 아래 "자동 전환"을 켜면 1분마다 확인해, 쓰고 있는 계정의 5시간·7일 사용량 중 높은 쪽이 기준(80·90·95%, 기본 90%)을 넘거나 한도에 닿은 서비스를 여유가 가장 많은 계정으로 바꿉니다. "사용"을 누른 것과 같은 전환이라 켜져 있는 CLI에도 같은 방식으로 적용됩니다.

- 바꿀 계정은 로그인돼 있고 사용량이 확인됐으며 기준보다 10%p 이상 낮아야 합니다(두 계정이 기준 근처에서 번갈아 바뀌지 않도록). "기본 계정"도 후보입니다.
- 한 서비스는 10분에 한 번까지만 자동으로 바꿉니다. 쓰고 있는 계정이 한도에 닿았으면 기다리지 않습니다.
- 마지막 자동 전환과 실패는 화면 아래에 표시됩니다.

## 사용량 조회

각 계정의 로그인 토큰으로 Claude·ChatGPT의 **공개 문서가 없는** 사용량 주소를 3분마다 조회합니다(`api.anthropic.com/api/oauth/usage`, `chatgpt.com/backend-api/wham/usage`). 공식 API가 아니므로 예고 없이 바뀌거나 막힐 수 있고, 서비스 약관상 문제가 될 수 있습니다. 토큰은 기록이나 화면에 내보내지 않습니다.

- **만료된 로그인 갱신**: 한동안 쓰지 않은 계정은 접근 토큰이 만료돼 사용량을 볼 수 없으므로, 앱이 그 CLI와 같은 방식으로 토큰을 갱신해(Claude `platform.claude.com/v1/oauth/token`, Codex `auth.openai.com/oauth/token`) 그 계정 폴더(macOS는 키체인 항목)에 바로 저장합니다. 갱신 토큰은 쓸 때마다 바뀌므로 두 곳에서 같은 토큰으로 갱신하면 로그인이 끊길 수 있어, 갱신과 계정 전환은 서비스마다 하나씩만 실행하고, Claude는 Claude Code의 잠금을 잡고 다시 읽은 뒤 갱신합니다. 켜져 있는 Codex와 잠금을 나눌 수 없으므로 Codex의 "사용 중" 로그인은 갱신하지 않고 Codex에 맡깁니다.
- 갱신이 거절되면(로그인 자체가 만료) "다시 로그인하세요"로 표시하고 파일은 건드리지 않으며 한 시간 뒤에 다시 시도합니다. 일시적인 실패는 15분 뒤에 다시 시도합니다. 자동 전환은 거절된 로그인으로 바꾸지 않습니다.
- 갱신은 됐는데 저장하지 못한 경우(드묾), 새 로그인을 데이터 폴더의 `profiles\refresh-rescue-<서비스>-<시각>.json`에 남깁니다(평문, 자동으로 쓰이지 않음, 손으로 되살릴 때용).

- 보이는 값: 5시간·7일 사용률과 초기화 시각(ChatGPT가 7일 구간만 알려 주는 계정은 7일만 보입니다), Claude는 응답의 `limits`에 오는 모델별 주간 한도(예: Fable)도 함께 표시합니다. 자동 전환은 5시간·7일만 봅니다.

## 설치

### Windows

[Releases](https://github.com/hongikarchi/AccountSwitch/releases/latest)에서 `AccountSwitch.App-win-Setup.exe`를 받아 실행합니다. 관리자 권한 없이 `%LOCALAPPDATA%\AccountSwitch.App`에 설치되고 시작 메뉴·바탕화면에 AccountSwitch가 생깁니다. Node.js는 필요 없습니다. 설치하지 않고 쓰려면 `AccountSwitch.App-win-Portable.zip`을 풀어 `AccountSwitch.exe`를 실행합니다(자동 업데이트 없음).

- **자동 업데이트**: 설치본은 켜진 뒤 1분, 이후 6시간마다 새 릴리스를 확인해 내려받고, 프로그램을 끝낼 때 적용합니다(트레이 메뉴 "재시작하여 업데이트"로 바로 적용).
- **창과 트레이**: 창을 닫아도 트레이에서 계속 실행됩니다(트레이 메뉴 "창을 닫아도 트레이에서 실행"). 끝내려면 트레이 메뉴의 "종료"를 누릅니다. "Windows 시작 시 실행"을 켜면 로그인할 때 트레이로 시작합니다.
- 서명되지 않은 파일이라 처음 실행할 때 Windows SmartScreen 경고가 나올 수 있습니다("추가 정보" → "실행").
- **삭제하면** 다른 계정을 "사용" 중이던 서비스는 원래 로그인("기본 계정")으로 자동으로 되돌린 뒤 설치 폴더(`%LOCALAPPDATA%\AccountSwitch.App`)만 지웁니다. 계정 데이터(`%LOCALAPPDATA%\AccountSwitch`)는 남깁니다. 삭제 후에도 원래 로그인이 돌아오지 않았다면 다시 설치해 "기본 계정"을 "사용"하세요.

### macOS (Apple silicon)

[Releases](https://github.com/hongikarchi/AccountSwitch/releases/latest)에서 `AccountSwitch.dmg`를 받아 열고, AccountSwitch를 응용 프로그램(Applications) 폴더로 끌어다 놓습니다.

- **처음 열 때**: Apple 개발자 서명이 없어 "확인되지 않은 개발자" 경고가 나옵니다. 창을 닫고 시스템 설정 → 개인정보 보호 및 보안 → 아래쪽 **"그래도 열기"**를 누릅니다(macOS 15부터는 우클릭 → 열기로는 열리지 않습니다). 창에 "서버를 시작하지 못했습니다"가 나오면 터미널에서 `xattr -cr /Applications/AccountSwitch.app`를 실행한 뒤 다시 엽니다.
- **메뉴 막대**: 메뉴 막대의 토글 모양 아이콘에서 열기·로그인 시 실행·창을 닫아도 메뉴 막대에 남기·업데이트 확인·종료를 합니다.
- **자동 업데이트**(Sparkle): 6시간마다 최신 릴리스를 확인해 내려받고, 앱을 끝낼 때 설치합니다("업데이트 확인…"으로 바로 설치). 업데이트는 EdDSA 서명으로 확인합니다.
- **지우기 전에** 메뉴 막대 아이콘 → **"원래 로그인으로 되돌리기…"**를 누르세요. macOS에는 삭제 프로그램이 없어, 앱을 휴지통에 넣기만 하면 다른 계정이 기본 로그인으로 남습니다. 계정 데이터(`~/Library/Application Support/AccountSwitch`)는 앱을 지워도 남습니다.
- Intel Mac용은 아직 없습니다.

## 필요한 것

- Windows 10/11 (Microsoft Edge WebView2 런타임: Windows 11과 대부분의 Windows 10에 이미 있음), 또는 macOS 13 이상(Apple silicon)
- 쓰려는 CLI: [Claude Code](https://docs.claude.com/en/docs/claude-code) (공식 설치본, npm 전역 설치 또는 PATH), [Codex CLI](https://github.com/openai/codex) (npm 전역 설치, Homebrew 또는 PATH). macOS 앱은 로그인 셸의 PATH로 CLI를 찾습니다.
  - 다른 위치에 있으면 `ACCOUNTSWITCH_CLAUDE_PATH`, `ACCOUNTSWITCH_CODEX_PATH`로 실행 파일 경로를 지정합니다.

## 소스에서 실행

[Node.js](https://nodejs.org/) 24.15 이상이 필요합니다.

```powershell
npm install
npm start          # 화면을 빌드하고 기본 브라우저로 엽니다
```

- 이미 켜져 있으면 새로 띄우지 않고 켜진 화면을 엽니다.
- `npm start -- --no-open`: 브라우저를 열지 않습니다(주소는 콘솔에 나옵니다).
- `ACCOUNTSWITCH_PORT`: 포트 고정(기본은 빈 포트 자동 선택), `ACCOUNTSWITCH_DATA`: 데이터 폴더 변경.

## 개발

```powershell
npm test           # 단위·서버 시험
npm run typecheck
npm run format
npm run build:exe        # release\engine\AccountSwitch-engine.exe: 앱 서버 (Node 24.15 이상으로 실행해야 함: 실행 중인 Node가 exe에 들어감)
npm run build:desktop    # release\app\AccountSwitch.exe: 창·트레이 프로그램 (.NET SDK 필요)
npm run build:installer  # release\installer\: Velopack 설치 파일·업데이트 패키지
npm run build:mac        # (macOS) release/mac/: AccountSwitch.app·dmg·업데이트용 zip (Xcode 명령줄 도구 필요)
npm run build:icons      # assets/brand/: 로고에서 아이콘 파일을 다시 만듭니다 (평소 빌드에는 필요 없음)
```

`package.json`의 버전과 같은 태그(`v0.2.0`)를 올리면 GitHub Actions(`.github/workflows/release.yml`)가 Windows와 macOS에서 시험·빌드한 뒤, 두 OS의 설치 파일과 업데이트 패키지(Windows: Velopack, macOS: Sparkle `appcast.xml`)를 같은 릴리스에 올리고, 설치된 프로그램이 이를 받아 업데이트합니다. macOS 업데이트 서명 키는 저장소 비밀값 `SPARKLE_PRIVATE_KEY`이고, 공개키는 `src/desktop/mac/sparkle-public-key.txt`입니다(비밀키를 잃으면 설치된 macOS 앱이 새 업데이트를 받지 못합니다). 잘못된 릴리스도 모든 설치본에 퍼지므로 확인한 뒤에 태그를 올리세요.

| 위치 | 내용 |
|---|---|
| `src/core/account-profiles.ts` | 계정 목록 (추가·이름 변경·순서·선택·제거, 폴더 경로 검사) |
| `src/core/default-login.ts` | 기본 로그인 전환 (로그인 옮기기, Claude Code 잠금) |
| `src/core/auto-switch.ts` | 사용량 기준 자동 전환 |
| `src/core/restore.ts` | 삭제할 때 원래 로그인 되돌리기 |
| `src/core/account-login.ts` | 공식 CLI로 로그인·로그아웃 (주소·코드 표시, 10분 제한) |
| `src/core/account-usage.ts` | 로그인한 사람·요금제, 사용량 조회(모델별 한도 포함), 전환할 계정 고르기 |
| `src/core/cli.ts` | CLI 찾기, 계정별 환경 변수, 로그인 상태 확인 |
| `src/core/setup/` | 설치 탭: 항목 목록과 고정 버전(`manifest.ts`), 점검, 설치 실행 |
| `setup-content/` | AI 작업 설정의 내용: 전역 규칙, Claude 설정, 스킬, Paseo 설정 (앱 안에 함께 들어감) |
| `src/core/launcher.ts` | 터미널 열기: 브라우저에서 열기 |
| `src/core/launcher-paseo.ts` | Paseo 열기: 폴더를 Paseo에 넣고 창 띄우기 |
| `src/server/` | `127.0.0.1` 로컬 서버와 API (`/api/v1/accounts/*`, `/api/v1/setup/*`, `/api/v1/launcher/*`) |
| `src/ui/` | React 화면 |
| `src/core/keychain.ts` | macOS 로그인 키체인 (Claude Code의 로그인 항목) |
| `src/core/token-refresh.ts` | 만료된 로그인 갱신 (Claude·Codex 토큰 주소) |
| `src/desktop/shell/` | Windows: 창(WebView2)·트레이·자동 시작·업데이트(Velopack) 프로그램 (C#, .NET Framework 4.8) |
| `src/desktop/mac/` | macOS: 메뉴 막대·창(WKWebView)·로그인 시 실행·업데이트(Sparkle) 앱 (Swift) |
| `scripts/` | 앱 서버(Node SEA), 프로그램·설치 파일·업데이트 목록·아이콘 빌드 |
| `assets/brand/` | 로고와 아이콘 |
| `docs/` | 0.3 작업 문서 (`CLAUDE.md`에 안내) |

## 다음 단계

1. **코드 서명**: Windows SmartScreen·macOS Gatekeeper 경고를 없애는 코드 서명(macOS는 Apple 개발자 계정·공증 필요).
2. **Intel Mac**: macOS 앱의 x64 빌드.

## 출처

[VIDE](https://github.com/hongikarchi/VIDE)의 AI 계정 기능에서 분리했습니다.

## 라이선스

[MIT](LICENSE)
