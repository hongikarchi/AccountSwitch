# Getting the maps from 국토정보플랫폼

The continuous digital topographic map (연속수치지형도) and the orthophoto (정사영상), downloaded by an agent with
the user doing only what is theirs. The browser, and what to do when it fails, is the global Browser rule; the
sign-in is the `secret-store` skill.

| Step | Who | Seen |
|---|---|---|
| 1 Settle what and where | agent | |
| 2 Sign in | agent, with the stored login; otherwise the user | 2026-12-14 |
| 3 Find the place and the map | agent | 2026-12-14 |
| 4 **The application form** | **the user**: purpose, consent | 2026-12-14 |
| 5 Choose the layers, wait | agent | 2026-12-14 |
| 6 The transfer program | agent up to its window, then whoever can reach it | 2026-12-11 |
| 7 Unpack and check | agent | |

An agent followed this file from the sign-in to the 다운로드 button on 2026-12-14, in about 8 minutes; what differed was
corrected here. Steps 6 and 7 were not part of that run. When the site looks different, look first, then correct this file.

## 1. Settle what and where

Read these from the project's `SKILLS.md`; ask once for what is missing and write it there:

- the site (address or lot), to search the map with
- **the download folder** of the project. The transfer program does not know it and proposes another one (step 6)
- the purpose and its ground for the application form, in the user's words

Needed: the topographic map as SHP with the layers of step 5, and, only when a picture is wanted and the user has
decided on its use (`orthophoto.md`, What follows for this skill), the orthophoto.

## 2. Sign in

Open `https://map.ngii.go.kr/ms/map/NlipMap.do`. If the page shows the user signed in, go on. Otherwise press 로그인
(top right): a small window to choose from opens first; it leads to a page of sign-in methods, where 아이디 로그인 is
picked by its text. The id and password fields are then on `www.ngii.go.kr/member/login.do`. With `NGII_LOGIN` in the 키 tab, type it with `secret-store`'s `ego-fill.mjs`
(`--host www.ngii.go.kr`). Without it, ask the user to sign in once in that window.

In a browser that does not show popups, open the popup's address in the same tab.

## 3. Find the place and the map

- **연속수치지형도**: search the address, pick the result, choose 수치지도, then 연속수치지형도(SHP파일), and press 다운로드.
  Nothing else is needed. Do not press 공간정보받기 first: it clears the search. What comes is **a circle of 300 m around
  the picked place**, not a sheet. `site_model.py` with its usual 150 m around a small site fits in it; for a larger site
  or `--around`, pick further places too.
- **정사영상**: under 통합지도검색. Tick the sheets `ortho.py sheets` names. At most 18 go into one request.

The menu path 국토정보플랫폼 > 국토정보맵 > 연속수치지형도 1:5,000 > the area > SHP is the fallback.

## 4. The application form: stop here

The name and the birth date are filled in already, from the account (2026-12-14). What is left is two boxes for the purpose
and its ground, and consent to the conditions of use. It is a statement by the person, so **the agent does not send it on
its own**:

1. Fill in the two boxes from step 1. Leave the consent boxes alone, and the birth date if it is empty.
2. Tell the user, in Korean: what is being requested (which map, which sheets), the purpose written there, and each
   condition they are asked to agree to, as the page words it. The consent names the ban on taking the data abroad: the
   section at the end of this file.
3. The user ticks the consent in the browser window (and types the birth date if it is empty). They press the send button, or say in
   so many words that the agent may press it for this request. An approval for one request does not cover the next.

Never write the birth date into the chat, `SKILLS.md` or any file.

## 5. Choose the layers, and wait

The request is now in 마이페이지, in the list of applications.

- **연속수치지형도**: press 자료선택. A popup has fields for the form (SHP), the year and the CRS, and the list of layers. The
  교통 group is ticked when it opens, the others are not. Leave the CRS as offered, the newest year, and see that these are
  ticked before submitting:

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

- ego lite may first ask whether the site may reach the local network (로컬 네트워크 접근). That is how the page calls the
  program. The question is in the browser's own frame: ask the user to allow it.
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

## Not abroad without asking: the law on taking maps out of the country

**Asked once for a project, not at every upload.** Before anything made from the maps first goes to a server abroad (a share
page, cloud storage, a repository host, an online converter, a picture handed to an online model):

1. Look in the project's own working notes (its CLAUDE.md, or where that file says) for the answer. When it is there for
   this kind of thing, follow it and do not ask again.
2. Otherwise tell the user in a line or two what article 16 says and what would go where, and ask. A private place abroad
   is abroad too; when a service does not say where its servers stand, treat it as abroad.
3. Write the answer, with its date and the kinds it covers, into those working notes. Never into this skill or another
   public place.

| Kind | Until the user has decided for the project |
|---|---|
| Original map files, aerial picture files, pictures with coordinates (`ortho.jpg` with `ortho.json`, a textured model) | **stay off servers abroad**: the article names 지도등 and 측량용 사진 most directly |
| Models made from them, and pictures of such models | ask before the first one goes |

Quote the text below; do not judge whether a case falls under it. Who can answer: 국토지리정보원.

Read on 2026-12-14 with the `law-db` skill; in force since 2026-07-01. Read them again when the answer matters.

> **공간정보의 구축 및 관리 등에 관한 법률 제16조제1항** 누구든지 국토교통부장관의 허가 없이 기본측량성과 중 지도등 또는
> 측량용 사진을 국외로 반출하여서는 아니 된다. 다만, 외국 정부와 기본측량성과를 서로 교환하는 등 대통령령으로 정하는
> 경우에는 그러하지 아니하다.

> **같은 법 제108조** 다음 각 호의 어느 하나에 해당하는 자는 2년 이하의 징역 또는 2천만원 이하의 벌금에 처한다. (…)
> 3. 제16조 또는 제21조를 위반하여 측량성과를 국외로 반출한 자

> **같은 법 시행령 제16조제1항** 법 제16조제1항 단서에서 "외국 정부와 기본측량성과를 서로 교환하는 등 대통령령으로 정하는
> 경우"란 다음 각 호의 경우를 말한다.
> 1. 대한민국 정부와 외국 정부 간에 체결된 협정 또는 합의에 따라 기본측량성과를 상호 교환하는 경우
> 2. 정부를 대표하여 외국 정부와 교섭하거나 국제회의 또는 국제기구에 참석하는 자가 자료로 사용하기 위하여 지도나 그 밖에
>    필요한 간행물(이하 "지도등"이라 한다) 또는 측량용 사진을 반출하는 경우
> 3. 관광객 유치와 관광시설 홍보를 목적으로 지도등 또는 측량용사진을 제작하여 반출하는 경우
> 4. 축척 5만분의 1 미만인 소축척의 지도(수치지형도는 제외한다. 이하 이 조에서 같다)나 그 밖에 필요한 간행물을 국외로
>    반출하는 경우
> 5. 축척 2만5천분의 1 또는 5만분의 1 지도로서 「국가공간정보 기본법 시행령」 제24조제3항에 따른 보안성 검토를 거친 지도의
>    경우(등고선, 발전소, 가스관 등 국토교통부장관이 정하여 고시하는 시설 등이 표시되지 않은 경우로 한정한다)
> 6. 축척 2만5천분의 1인 영문판 수치지형도로서 「국가공간정보 기본법 시행령」 제24조제3항에 따른 보안성 검토를 거친
>    지형도의 경우

(제16조제2항 has a second ban, for data the institute may not give out. The law's articles have further paragraphs not
quoted here.)
