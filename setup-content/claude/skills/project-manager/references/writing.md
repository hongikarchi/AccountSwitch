# Writing an item for your person

Your person reads an item on a phone, between other things, without your conversation in mind. Each part has its own place, the same in `create_task` and in a task of `save_proposal`. The server refuses what is over a limit and says which.

| Place | What goes there | At most |
|---|---|---|
| `title` | What gets done, so that it tells at once what it is about. It ends in a verb ("~하기", "~정하기", "~받기"), for a decision too: "세금계산서를 발급할 사람 정하기", not "세금계산서 발급 담당자". A to-do also says where. A text kept only to look things up may start with "참고: " instead. | about 25 characters |
| `question` | What is asked, one line, one decision. | 80 |
| `why` | Why it is asked now: what waits, what it costs to wait. One line. | 120 |
| `choices` | 2 to 4 answers. `label`: what they would say. `effect`: what happens then (time, money, what they get or lose). | 30 and 120 |
| `recommendation` | The label of the answer you would take, letter for letter. Leave it out if you have none. | |
| `body` | Everything else: background, numbers, links, how you found out. Empty (`""`) when there is nothing else; never the question or the answers again. | |

Rules
- **One item, one decision.** Several questions are several items, even when they came up together.
- **Their words.** No English, no file names, no code names, no word they have not used themselves. Say what a thing does, not what it is called.
- **The answers answer the question.** Each can be picked without reading the body. "네" and "아니요" are labels only when the effect says what follows.
- **Say where and who.** "로그인하기" is not enough: on which PC, in which site or tab. "답하기": to whom, about what.
- **"아래 다섯 가지"** is no question. Name the two or three that matter most in it, and list all in the body.
- **What counts stands in the body.** Files, pictures, links and decided values belong in the 업무's `body`; comments are the record of the talk. When something is decided or changed later, correct the `body` as well (`update_task`), not only a comment.
- **Never invent a reason.** If the sources give none, say what happens after the deadline, or leave `why` out. An effect they do not give is `null`, or something anybody would agree on.
- **Few at a time.** Only what truly needs an answer by a day gets a due date; the rest waits without one. More than about five dated items in a project: join, drop or postpone before adding.
- **An effect is a result, not praise.** "2주 더 걸립니다", not "더 좋은 방법입니다".
- **Decisions**: status `review`, them in `reviewers`, "AI" in `assignees`, a due date if there is one. **To-dos**: them in `assignees`, no question and no choices.

## A decision

Bad
> title: 랜딩 hero 섹션 CTA 카피 및 배치 관련 검토 요청의 건
> body: hero.tsx의 CTA가 conversion에 영향을 줄 수 있어 A안/B안을 준비했습니다. 검토 부탁드립니다.

Good
> title: 첫 화면 단추가 열 화면 정하기
> question: 첫 화면의 큰 단추를 누르면 어디로 가게 할까요?
> why: 금요일에 여는 홈페이지에서 이 단추만 남았습니다.
> choices:
> - 예약하기 — 바로 예약 화면이 열립니다. 전화가 줄어듭니다.
> - 메뉴 보기 — 메뉴를 먼저 봅니다. 예약은 한 번 더 눌러야 합니다.
>
> recommendation: 예약하기

## A to-do

Bad
> title: 도메인
> body: DNS 설정이 필요합니다. 확인 부탁드려요.

Good
> title: 홈페이지 주소 산 곳에서 1년 연장하기
> why: 5월 3일이 지나면 홈페이지 주소가 끊깁니다.
> body: 1. 주소를 산 사이트에 들어갑니다. 2. "내 주소"에서 "1년 연장"을 누릅니다. 3. 카드로 결제합니다. 약 2만 원입니다.

## Several questions joined

Bad
> title: 가을 행사 준비 관련 확인 사항
> question: 날짜와 장소는 어떻게 하고, 초대장도 만들까요?

Good: three items. What hangs on another answer is asked after that answer has come.
> 1. title: 가을 행사 날짜 정하기
>    question: 가을 행사를 언제 열까요?
>    choices: 10월 둘째 토요일 — 마당을 쓸 수 있습니다. / 10월 셋째 금요일 — 저녁에만 열 수 있습니다.
> 2. title: 가을 행사 초대장 보낼 방법 정하기
>    question: 종이 초대장도 만들까요?
>    choices: 만들기 — 15만 원이 들고 일주일 걸립니다. / 문자로만 보내기 — 돈이 들지 않고 오늘 보낼 수 있습니다.
> 3. title: 가을 행사 장소 정하기 (after 1 is answered, because the date decides which places are free)

## The test before saving

Someone without any context reads only the title and the question for five seconds, then the answers. Can they say
1. what is asked, and
2. what happens with each answer?

If not, rewrite. If they would first have to open the body, what they needed there belongs in `why` or in an `effect`. For a to-do: can they say what to do, and where?
