# What the street looks like: storeys, fronts, street furniture

The maps hold storeys and outlines. How a front looks, whether a ground floor is a shop, where the trees, poles, bus stops and walls stand has to be seen. This page says who may look at what, and how what was seen gets into the model.

The terms below were read on **2026-12-14** from the pages named. Terms change: before a project relies on a row, open its page again. This is a reading of published terms, not legal advice.

## The short answer

- **The office's own photos of the site are the source.** The agent may read them freely, and they may stay in the project.
- **In Kakao's and Google's street views the person looks, not the agent.** Both companies say that a program may not read facts out of the pictures, also when no picture is kept.
- **In Naver's and V-World's the agent looks and reads without asking first** (user, 2026-12-14, #153), one place at a time. Their terms do not name this case.
- From none of them: no picture kept, none used as a texture, nothing collected in bulk. Temporary captures are deleted at the end.

## Who may look at what

| Service | A person looks and notes what they see | An agent looks and reads off facts | Keeping a capture |
|---|---|---|---|
| The office's own photos, pictures with permission | Yes | Yes | Yes |
| Kakao map, 로드뷰 | Yes | **No** | No |
| Google Street View | Yes, for looking. Google forbids making data from the pictures, so take measures and counts from the office's photos | **No** | No |
| Naver map, 거리뷰 | Yes | Yes, without asking, place by place. The terms do not name it | Not allowed by anything that was found: no |
| V-World (its 3D map; whether it has a street view was not found) | Yes | Yes, without asking, place by place. The terms do not name it | Captures are foreseen, with the mark that they were made with the platform; saving its data is not |

What they say:

**Kakao.**
- The terms of its services, in force since 2026-09-30, article 12, forbid "회사의 서비스 정보를 이용하여 얻은 정보를 회사의 사전 승낙 없이 복제 또는 유통시키거나 상업적으로 이용하는 행위" (`https://www.kakao.com/policy/terms?type=ts&lang=ko`).
- Its staff on the developer forum, about its map SDK, 2026-11-23: judging the 로드뷰 with an image recognition model is not allowed, "원본 이미지를 공개하거나 저장하지 않고, 판정 결과와 좌표만 저장하는 경우에도 동일합니다", nor when everything is thrown away afterwards, on the user's own PC or on a server (`https://devtalk.kakao.com/t/152943`).
- The same, 2026-11-11: capturing and keeping views lot by lot for an internal document is not allowed, "별도의 이용 승인이나 유료 계약을 통한 제공도 지원하지 않습니다", and photos for a document should be one's own (`https://devtalk.kakao.com/t/152706`).
- The answers are about programs that use the SDK. No text was found that treats an agent in a browser otherwise. An older guide allows map captures in print with the source named (`https://kakaomap.tistory.com/257`); the newer answers are stricter.
- `https://map.kakao.com/robots.txt` closes the site to AI programs by name.

**Google.**
- The guidelines for Maps, Earth and Street View (no date on the page): "You may not screenshot Street View imagery or remove it from embedded sources for any purpose." Prohibited are also "Creating data from Street View images, such as digitizing or tracing information from the imagery" and "Using applications to analyze and extract information from the Street View imagery", for academic, nonprofit and commercial projects alike (`https://about.google/brand-resource-center/products-and-services/geo-guidelines/`).
- The Maps terms, last modified 2026-01-27, forbid copying the content beyond that page or fair use, and mass download (`https://www.google.com/intl/en/help/terms_maps/`).
- The general terms, effective 2026-07-30, forbid "using automated means to access content from any of our services in violation of the machine-readable instructions on our web pages" (`https://policies.google.com/terms?hl=en`).

**Naver.**
- The terms of its services, in force since 2026-10-01, forbid automated means without permission for signing up, signing in, posting, collecting members' IDs and posts, searching and clicking results, and the like, that is use "이용자(사람)의 실제 이용을 전제로 하는 네이버 서비스의 제공 취지에 부합하지 않는 방식으로" (`https://policy.naver.com/rules/service.html`). 거리뷰, captures and looking with an agent are not named.
- `https://map.naver.com/robots.txt` closes the site to AI programs by name. The map's own help pages were not read, because Naver does not let this kind of tool search them.

**V-World.**
- The terms, in force since 2026-10-30 (`https://www.vworld.kr/v4po_prcint_a001.do`). Article 13: captures of its map services must carry the mark that they were made with the platform. Article 19: information got through the service may not be copied, changed or published without prior consent, and "오픈플랫폼에서 제공되는 데이터는 무단으로 저장하지 못합니다". Article 14 lets it end a key's contract when its 3D data, which it calls restricted, is copied without consent.
- Looking with an agent is not named.

## Steps

1. **Ask for photos first.** Give the user a list of what is needed: each front along the street, the crossing, the walls and level changes at the edge of the lot. Photos taken with a phone are enough.
2. **Make the table** in the project's work folder, one row per building or object, with what the maps already say filled in:

   | Column | Example |
   |---|---|
   | object | the building's number in the model, or `pole`, `tree`, `bus stop` |
   | what | 5 storeys, shop on the ground floor, brick, flat roof |
   | source | `photo`, `seen by a person (Kakao)`, `seen by the agent (V-World)` |
   | date | of the photo or view, as it says |
   | certainty | seen, or guessed |

3. **What the photos do not show, look up** in Naver or V-World (step 4). What is in neither, the person looks up in Kakao's or Google's: give the user the rows still empty and the address of each place, and write in what they say. Do not open those two yourself, not even for one building: their terms forbid a program to read the pictures.
4. **Naver or V-World: look yourself, without asking first.**
   - Open one place, look, write the row, go on. No script that walks along a street, no row of places opened in one go.
   - The browser tool makes a temporary picture each time it looks. Have it written into one new, empty folder outside the project and outside git, or note each path it prints.
   - When the rows are written, delete exactly those pictures, and say so with their number. Delete nothing else from a shared temporary folder.
   - What the agent saw also stays in the conversation's record and went to the model's provider. Deleting the files does not undo that.
5. **Into the model as simple shapes**, each marked as `거리 모습 (추정)` with its source, on layers of its own. Never put a street view picture onto a surface.
6. **Tell the user** how many rows came from photos, from a person and from the agent, and how many are guesses.
