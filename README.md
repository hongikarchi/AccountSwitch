# AccountSwitch

Claude Code와 Codex CLI(ChatGPT)의 **구독 계정을 여러 개** 등록해 두고 바꿔 쓰는 Windows·macOS 프로그램입니다.

- 계정마다 로그인 상태와 사용량(5시간·7일)을 한 화면에서 봅니다.
- 버튼 하나로 터미널과 VS Code가 쓸 계정을 바꿉니다.
- 새 PC에 Claude Code로 일하는 데 필요한 프로그램과 설정을 넣어 줍니다.
- 고른 폴더를 Paseo나 터미널에서 바로 엽니다(Windows).

아직 개발 중인 프로그램입니다(0.3).

## 설치

### Windows

1. [최신 릴리스](https://github.com/hongikarchi/AccountSwitch/releases/latest)에서 `AccountSwitch.App-win-Setup.exe`를 받아 실행합니다. 관리자 권한은 필요 없습니다.
2. "Windows의 PC 보호" 경고가 나오면 **추가 정보**를 누르고 **실행**을 누릅니다. 아직 프로그램에 서명이 없어서 나오는 경고입니다.

Windows 10과 11에서 됩니다. 설치하지 않고 쓰려면 `AccountSwitch.App-win-Portable.zip`을 풀어 `AccountSwitch.exe`를 실행합니다. 이때는 자동 업데이트가 없습니다.

### macOS

1. [최신 릴리스](https://github.com/hongikarchi/AccountSwitch/releases/latest)에서 `AccountSwitch.dmg`를 받아 열고, AccountSwitch를 응용 프로그램 폴더로 끌어다 놓습니다.
2. 처음 열면 "확인되지 않은 개발자" 경고가 나옵니다. 창을 닫고 **시스템 설정 → 개인정보 보호 및 보안**의 아래쪽에서 **그래도 열기**를 누릅니다.

macOS 13 이상, Apple 칩 Mac에서 됩니다. Intel Mac용은 아직 없습니다.

### 업데이트

새 버전은 저절로 내려받고, 프로그램을 끝낼 때 바뀝니다. 바로 바꾸려면 Windows는 트레이(화면 오른쪽 아래) 아이콘의 메뉴에서, Mac은 메뉴 막대 아이콘에서 업데이트를 누릅니다.

창을 닫아도 프로그램은 트레이나 메뉴 막대에 남아 있습니다. 완전히 끝내려면 그 메뉴에서 **종료**를 누릅니다.

## 처음 쓰는 순서

1. Claude Code나 Codex CLI가 없으면 **설치** 탭에서 먼저 설치합니다.
2. **계정** 탭에서 **+ 계정 추가**를 누르고 이름을 정한 뒤 로그인합니다.
3. 쓰고 싶은 계정의 **사용**을 누릅니다. 터미널과 VS Code가 그 계정을 씁니다.

## 화면

### 계정 탭

| 하고 싶은 일 | 방법 |
|---|---|
| 쓸 계정 바꾸기 | 계정의 **사용**을 누릅니다. 켜져 있는 Claude Code는 다음 메시지부터(Mac은 30초쯤 뒤부터) 새 계정을 쓰고, 켜져 있는 Codex는 다시 시작하면 새 계정을 씁니다 |
| 이름 바꾸기, 다시 로그인, 로그아웃, 제거 | 계정의 `⋯` 메뉴를 누릅니다. 사용 중인 계정은 먼저 다른 계정으로 바꿔야 로그아웃하거나 제거할 수 있습니다 |
| 순서 바꾸기 | 계정 줄을 끌어다 놓습니다 |
| 한도가 차면 저절로 바꾸기 | 화면 아래 **자동 전환**을 켭니다. 처음에는 꺼져 있습니다 |

"기본 계정"은 이 프로그램을 쓰기 전부터 있던 로그인입니다. 전환할 때는 로그인만 옮기고, 설정과 대화 기록은 그대로 둡니다. 자세한 동작은 [SPEC 2장](docs/spec/02-unchanged-behavior.md)에 있습니다.

### 설치 탭

이 PC에 무엇이 있는지 확인하고, 없는 것을 설치합니다. **버튼을 누르기 전에는 아무것도 설치하지 않습니다.**

| 버튼 | 하는 일 |
|---|---|
| 이미 세팅됨 (점검만) | 확인만 합니다 |
| 자동 설정 | 쓰는 프로그램을 고르면 필요한 것을 차례대로 설치합니다 |
| 줄마다 있는 **설치** | 그 항목과, 먼저 필요한 것만 설치합니다 |
| 전체 설치 | 없는 것을 한 번에 설치하고 AI 작업 설정까지 넣습니다. 앱을 업데이트한 뒤 새 규칙과 스킬을 넣을 때도 누릅니다 |

| 묶음 | 들어 있는 것 |
|---|---|
| 기본 | Git, GitHub CLI, Node.js, Cloudflare와 Vercel 배포 프로그램, uv, Python 3.13과 패키지, 터미널 기본 설정 |
| AI 프로그램 | Claude Code, Codex CLI, Paseo(대화를 탭으로 나눠 쓰는 프로그램) |
| 브라우저 | ego lite(AI가 웹사이트를 다룰 때 쓰는 브라우저). Mac에서는 설치한 뒤 한 번 열어 첫 설정을 마쳐야 합니다 |
| 업무 프로그램 | Windows에서 Rhino와 Blender에 필요한 연결 프로그램을 설치하고 ZWCAD를 확인합니다 |
| AI 작업 설정 | AI가 일하는 규칙, Claude 설정, Paseo 설정, [공용 스킬](#공용-스킬) |

- 이미 있는 프로그램은 그대로 둡니다. Rhino 8과 ZWCAD는 직접 설치해야 합니다.
- **전체 규칙과 공용 스킬은 항상 최신 버전으로 바꿉니다.** 직접 고친 것이 있으면 먼저 `~/.claude/backups/`에 백업합니다. 직접 만든 스킬은 건드리지 않습니다.
- 항목별 설치 방법은 [Windows](docs/spec/03-03-item-catalog.md)와 [macOS](docs/spec/03-12-macos-programs.md) 문서에, AI 작업 설정은 [SPEC 3.11](docs/spec/03-11-ai-settings.md)에 있습니다.

### 키 탭

AI가 일할 때 쓰는 API 키와 자료 사이트 로그인을 넣어 두는 곳입니다.

- 값은 이 PC에 잠가서 저장하고, 화면에 다시 보여 주지 않습니다.
- **연결**에서 GitHub, Cloudflare, Vercel에 버튼으로 로그인합니다. 이 로그인은 각 프로그램이 보관하고 AccountSwitch는 저장하지 않습니다.
- 사이트 로그인을 저장하면 AI가 그 사이트에 로그인해도 된다고 허락하는 것입니다. ego lite가 없을 때는 비밀번호가 AI 대화 기록에 남을 수 있으니, **다른 곳에 쓰지 않는 비밀번호만** 넣으세요.
- Claude, ChatGPT, GitHub, 메일, 은행 계정은 넣지 마세요.

자세한 동작은 [SPEC 8장](docs/spec/08-keys-and-site-logins.md)에 있습니다.

### Paseo 열기, 터미널 열기 (Windows)

계정 탭 아래쪽 버튼입니다. 폴더를 고르면 Paseo나 터미널에서 그 폴더를 열고, "사용" 중인 계정으로 일합니다. `\\서버\폴더` 같은 네트워크 경로는 드라이브 문자로 연결한 뒤 고르세요. 자세한 동작은 [SPEC 4장](docs/spec/04-launcher.md)에 있습니다.

## 안 될 때

| 이럴 때 | 이렇게 하세요 |
|---|---|
| 계정에 "다시 로그인하세요"가 나옴 | 그 계정에 다시 로그인합니다. Claude 로그인은 2~3주가 지나면 끝나고, 3일 전부터 만료 날짜가 보입니다 |
| Claude Code가 갑자기 사라짐 | 업데이트가 중간에 멈춘 것일 수 있습니다. 계정 탭에 나오는 **고치기**를 누릅니다 |
| 설치가 실패함 | **다시 시도**를 누릅니다. 이유는 **로그 보기**에 있습니다. 권한을 묻는 창이 뜨면 "예"를 누릅니다 |
| Claude Code나 Codex CLI를 못 찾음 | 환경 변수 `ACCOUNTSWITCH_CLAUDE_PATH`, `ACCOUNTSWITCH_CODEX_PATH`에 실행 파일의 위치를 적습니다 |
| 이전 모델링 연결이 남아 있음 | Rhino와 Blender를 닫고 설치 탭에서 **이전 모델링 연결**의 **정리**를 누릅니다. 이전 연결을 백업하고 지웁니다 |
| Rhino, Grasshopper, Blender, ZWCAD가 AI와 연결되지 않음 | 설치 탭에서 해당 프로그램의 **빠른 연결**을 설치하고 프로그램을 다시 엽니다 |
| 남이 만든 저장소를 Paseo로 열 때 | 그 안에 `.mcp.json` 파일이 있으면 먼저 내용을 확인하세요. Paseo는 거기 적힌 프로그램을 묻지 않고 켭니다 |
| Rhino 파일이 읽기 전용으로 열림 | Rhino를 껐다가 다시 켭니다. |
| Mac에서 "서버를 시작하지 못했습니다"가 나옴 | 터미널에서 `xattr -cr /Applications/AccountSwitch.app`를 실행하고 다시 엽니다 |
| 사용량이 안 보임 | 사용량은 공식으로 공개된 주소에서 오는 것이 아니라서, 서비스가 바뀌면 막힐 수 있습니다 |

그래도 안 되면 [이슈](https://github.com/hongikarchi/AccountSwitch/issues)에 남겨 주세요. 누구나 볼 수 있는 곳이니 비밀번호나 개인 정보는 적지 마세요.

## 데이터가 있는 곳

| | Windows | macOS |
|---|---|---|
| 계정 목록, 추가한 계정의 로그인, 키, 로그 | `%LOCALAPPDATA%\AccountSwitch` | `~/Library/Application Support/AccountSwitch` |
| 사용 중인 계정의 로그인 | `~/.claude`, `~/.codex` | 로그인 키체인, `~/.codex` |

- 로그인은 Claude Code와 Codex CLI가 직접 합니다. AccountSwitch는 계정 비밀번호를 저장하지 않습니다.
- 앱 화면은 이 PC 안에서만 열립니다. 다른 기기에서는 접속할 수 없습니다.

### 지울 때

- **Windows**: 프로그램을 삭제하면 원래 쓰던 로그인("기본 계정")으로 저절로 돌아갑니다.
- **macOS**: 앱을 지우기 **전에** 메뉴 막대 아이콘에서 **원래 로그인으로 되돌리기…**를 누르세요.
- "기본 계정"을 직접 제거했다면 되돌릴 로그인이 없어, 사용 중이던 계정이 그대로 남습니다.
- 위 표의 데이터 폴더는 프로그램을 지워도 남습니다.

## 공용 스킬

스킬은 AI에게 일하는 방법을 알려 주는 안내서입니다. 설치 탭의 **AI 작업 설정**이 넣어 줍니다. 스킬마다 내용은 [`setup-content/claude/skills/`](setup-content/claude/skills)에 있고, 어디까지 실제로 시험했는지는 [SPEC 3.11](docs/spec/03-11-ai-settings.md)에 있습니다.

| 분야 | 스킬 | 하는 일 |
|---|---|---|
| 일하는 방식 | `paseo-workflow` | 작업마다 탭을 나눠 일하기 |
| | `control-tower` | 모든 프로젝트를 한 채팅에서 표로 보기 |
| | `progress-report` | 진행 상황을 표로 보고하기 |
| | `ui-review` | 화면 디자인 점검하기 |
| 연결 | `calendar-in-project` | 구글 캘린더에 일정 넣기 |
| | `app-control` | 열어 둔 Rhino, Grasshopper, Blender, ZWCAD를 명령으로 제어하고 Design System과 알것을 프로젝트에 연결하기 |
| | `knowthings` | 알것에서 사무소 자료를 여러 번 찾아 조사하거나 출처를 밝혀 문서 쓰기 |
| | `project-manager` | 팀 업무를 찾고, 카톡·메일·문서를 업무와 댓글로 정리한 제안 만들기(승인은 project-manager 화면에서 직접) |
| | `secret-store` | 키 탭에 넣은 키를 안전하게 쓰기 |
| | `account-switch` | 앱 화면 없이 계정 목록을 보고, 계정을 바꾸고, 다시 로그인하기 |
| 코드 | `code-manager` | 코드 프로젝트의 폴더와 문서를 잡고 검사하기 |
| | `design-system` | 웹 프로젝트의 색, 글자, 간격, 부품을 Design System 프로그램으로 보고 바꾸기 |
| | `app-icons` | 로고 하나로 프로그램 아이콘 만들기 |
| | `code-to-kakao` | 바뀐 내용을 카톡 메모로 쓰기 |
| Figma와 PDF | `figma-to-pdf` | Figma 페이지를 PDF 하나로 뽑기 |
| | `compress-pdf` | PDF를 가볍게 만들기 |
| | `print-check` | 인쇄하기 전에 점검하기 |
| | `talk-to-figma` | 회의 녹음과 메모를 Figma에 정리하기 |
| | `prompt-in-figma` | Figma에 적힌 메모대로 고치기 |
| | `dwg-to-figma` | CAD 도면을 Figma에 넣기 |
| | `link-to-figma` | 공유 폴더의 그림을 Figma에 연결하기 |
| Figma와 웹 | `figma-to-html` | Figma를 웹 페이지로 바꾸기 |
| | `html-to-figma` | 앱 화면과 웹 페이지를 Figma로 옮기고, 거기서 고친 것을 코드로 가져오기 |
| | `link-figma-and-html` | Figma와 웹 페이지의 내용을 맞추기 |
| | `media-to-web` | 그림과 영상을 웹용으로 가볍게 만들기 |
| 건축 | `rhino-to-render` | Rhino 모델로 사진 같은 그림 만들기 |
| | `rhino-to-dwg` | Rhino 모델에서 뽑은 도면을 사무소 기준 CAD 파일(DWG)로 만들기 |
| | `rhino-to-sketchup` | Rhino 모델을 협력사가 고칠 수 있는 SketchUp 파일로 만들기 |
| | `site-to-rhino` | 국가 지도 자료로 대지와 주변을 Rhino에 만들기 |
| | `photo-to-rhino` | 사진을 보고 주변 건물의 정면, 간판, 지붕과 거리 시설물을 Rhino에 자세히 만들기 |
| | `photo-to-object` | 사진이나 도면을 보고 가구, 선반, 장비를 Rhino 블록으로 만들기 |
| | `law-db` | 법령과 조례를 받아 조문 찾기 |
| 파일 | `output-to-server` | 결과물을 날짜 이름으로 서버에 올리기 |

## 개발

[Node.js](https://nodejs.org/) 24.15 이상이 필요합니다.

```powershell
npm install
npm start               # 화면을 만들고 기본 브라우저로 엽니다
npm test                # 시험
npm run build:desktop   # Windows 프로그램을 release\app에 만듭니다 (.NET SDK와 Rust 필요)
npm run build:mac       # Mac 앱을 release/mac에 만듭니다 (Mac, Xcode 명령줄 도구, Rust 필요)
```

소스에서 실행해도 **사용**을 누르면 이 PC의 실제 로그인이 바뀝니다. 시험할 때는 환경 변수 `ACCOUNTSWITCH_DATA`로 다른 데이터 폴더를 쓰고, **사용**은 누르지 마세요.

| 위치 | 내용 |
|---|---|
| `src/core/` | 계정 전환, 설치, 연결, 키 저장 |
| `src/engine/` | 이 PC 안에서만 열리는 앱 서버 (Rust). 앱이 늘 켜 두는 것입니다 |
| `src/server/` | 같은 일을 하는 이전 앱 서버 (Node). 설치를 맡고, Rust 서버가 켜지지 않으면 대신 켜집니다 |
| `src/ui/` | 화면 (탭마다 폴더 하나) |
| `src/desktop/` | Windows와 macOS의 창 프로그램 |
| `setup-content/` | AI 작업 설정으로 들어가는 규칙과 스킬 |
| `docs/` | 동작([SPEC](docs/SPEC.md)), 모양([DESIGN](docs/DESIGN.md)), 시험과 배포([PLAN](docs/PLAN.md)), 결정 이유([ADR](docs/adr)) |

## 출처

[VIDE](https://github.com/hongikarchi/VIDE)의 AI 계정 기능에서 분리했습니다. 글꼴은 [Pretendard](https://github.com/orioncactus/pretendard)입니다(SIL OFL 1.1, [라이선스](src/ui/public/fonts/PretendardVariable-OFL.txt)).

## 라이선스

[MIT](LICENSE)
