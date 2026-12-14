# Getting the maps from 국토정보플랫폼

The continuous digital topographic map (연속수치지형도) and the orthophoto (정사영상), downloaded by an agent with
the user doing only what is theirs. The browser, and what to do when it fails, is the global Browser rule; the
sign-in is the `secret-store` skill.

| Step | Who | Seen |
|---|---|---|
| 1 Settle what and where | agent | |
| 2 Sign in | agent, with the stored login; otherwise the user | 2026-12-14 |
| 3 Find and tick the sheets | agent | 2026-12-14 |
| 4 **The application form** | **the user**: birth date, purpose, consent | the form on 2026-12-14; sent in a project on 2026-12-11 |
| 5 Choose the layers, wait | agent | 2026-12-11 |
| 6 The transfer program | agent up to its window, then whoever can reach it | 2026-12-11 |
| 7 Unpack and check | agent | |

No single run from step 1 to 7 by an agent has been made from this file yet. When the site looks different, look
first, then correct this file.

## 1. Settle what and where

Read these from the project's `SKILLS.md`; ask once for what is missing and write it there:

- the site (address or lot), to search the map with
- **the download folder** of the project. The transfer program does not know it and proposes another one (step 6)
- the purpose and its ground for the application form, in the user's words

Needed: the topographic map as SHP with the layers of step 5, and, only when a picture is wanted and the user has
decided on its use (`orthophoto.md`, What follows for this skill), the orthophoto.

## 2. Sign in

Open `https://map.ngii.go.kr/ms/map/NlipMap.do`. If the page shows the user signed in, go on. Otherwise press 로그인
(top right): a popup opens; 아이디 로그인 in it opens another, on `www.ngii.go.kr/member/login.do`, with the id and
password fields. With `NGII_LOGIN` in the 키 tab, type it with `secret-store`'s `ego-fill.mjs`
(`--host www.ngii.go.kr`). Without it, ask the user to sign in once in that window.

In a browser that does not show popups, open the popup's address in the same tab.

## 3. Find and tick the sheets

Search the place and pick a result. Choose 수치지도, then the category: 연속수치지형도(SHP파일) is in its list
(정사영상 is under 통합지도검색). Tick the sheet or sheets the site and 150 m around it lie on, then press 다운로드.
At most 18 orthophoto sheets go into one request.

The menu path 국토정보플랫폼 > 국토정보맵 > 연속수치지형도 1:5,000 > the area > SHP is the fallback.

## 4. The application form: stop here

The form asks for a birth date, the purpose and its ground, and consent to the conditions of use. It is a statement
by the person, so **the agent does not send it on its own**:

1. Fill in the purpose from step 1. Leave the birth date and the consent boxes alone.
2. Tell the user, in Korean: what is being requested (which map, which sheets), the purpose written there, and each
   condition they are asked to agree to, as the page words it.
3. The user types the birth date and ticks the consent in the browser window. They press the send button, or say in
   so many words that the agent may press it for this request. An approval for one request does not cover the next.

Never write the birth date into the chat, `SKILLS.md` or any file.

## 5. Choose the layers, and wait

The request is now in 마이페이지, in the list of applications.

- **연속수치지형도**: press 자료선택. A popup lists the layers. Tick the ones this skill uses and submit:

  | Layer | Code | For |
  |---|---|---|
  | 건물 | `B0010000` | masses |
  | 도로경계, 도로중심선 | `A0010000`, `A0020000` | roads |
  | 등고선, 표고점 | `F0010000`, `F0020000` | terrain. Forgotten, they mean a second request |

  More only when the project needs them. The row then reads 가공처리중 and later turns into 다운로드. Look again every
  few minutes, not in a tight loop; when it takes long, tell the user and go on with other work.
- **정사영상**: no layers to choose.

## 6. The transfer program

다운로드 starts a program of its own (Innorix), in a window outside the browser. Browser tools do not see it.

- Its save folder is **not** the project's: it was set to an unrelated folder each time. Set the project's download
  folder before starting, every time.
- If no tool reaches that window, ask the user to set the folder (give the full path to paste) and press its start
  button. If the program is not installed, the page offers it: installing is the user's decision.

## 7. Unpack and check

Unpack each archive into a new, empty folder of its own under the download folder. Then:

- the topographic map: for every layer `.shp`, `.dbf`, `.prj` and `.cpg` lie together, and both terrain layers are
  there. Then the [check] of the playbook's step 0.
- the orthophoto: the picture and its metadata `.xml` stay side by side.

Write the folder, the date and the sheet numbers into the project's `SKILLS.md`. The files stay out of git.
