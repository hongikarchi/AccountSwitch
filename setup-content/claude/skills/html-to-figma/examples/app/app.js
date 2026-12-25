// An invented plant diary. Five screens: home, list, detail (with a dialog), form, profile (needs a sign-in).
const h = (html) => html;
const icon = (n) => `<svg class="icon"><use href="#i-${n}"></use></svg>`;
const plants = [
  ['fern', '창가의 고사리', '일주일에 두 번, 흙이 마르기 전에 물을 주고 분무기로 잎을 적셔 주세요. 직사광선은 피합니다.', '오늘 물 주기'],
  ['cactus', '사막에서 온 둥근 선인장과 작은 친구들', '한 달에 한 번만 물을 줍니다.', '12일 뒤'],
  ['monstera', '몬스테라 델리시오사', '잎이 커지면 지지대를 세우고 아래쪽 잎부터 닦아 주세요. 새 잎은 연두색으로 나옵니다.', '내일'],
  ['olive', '올리브나무', 'Needs at least 6 hours of sun. 겨울에는 실내로 옮깁니다.', '3일 뒤'],
];

class StarRating extends HTMLElement {
  connectedCallback() {
    const root = this.attachShadow({ mode: 'open' });
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(':host{display:inline-flex;gap:2px;align-items:center} i{width:14px;height:14px;background:#e0a100;clip-path:polygon(50% 0,61% 35%,98% 35%,68% 57%,79% 91%,50% 70%,21% 91%,32% 57%,2% 35%,39% 35%)} i.off{background:#d5dbd8} b{font:600 12px/1 "Pretendard Variable",sans-serif;margin-left:4px}');
    root.adoptedStyleSheets = [sheet];
    const n = Number(this.getAttribute('value'));
    root.innerHTML = [1, 2, 3, 4, 5].map((i) => `<i class="${i <= n ? '' : 'off'}"></i>`).join('') + `<b>${n}.0</b>`;
  }
}
customElements.define('star-rating', StarRating);

const AppBar = (title, { back, count } = {}) => h(`<header class="app-bar" data-component="AppBar">${back ? `<button class="icon-button" aria-label="뒤로">${icon('back')}</button>` : ''}<h1>${title}</h1><button class="icon-button" aria-label="알림" ${count ? `data-count="${count}"` : ''}>${icon('bell')}</button></header>`);
const TabBar = (on) => h(`<nav class="tab-bar" data-component="TabBar">${[['home', '홈'], ['list', '식물'], ['user', '내 정보']].map(([i, t]) => `<a href="#${i}" ${i === on ? 'aria-current="page"' : ''}>${icon(i)}${t}</a>`).join('')}</nav>`);
const PlantCard = ([pic, name, text, when]) => h(`<li class="card plant" data-component="PlantCard"><img src="pictures/${pic}.svg" alt="${name}" loading="lazy"><div class="text"><h3>${name}</h3><p>${text}</p><div class="meta"><span class="tag">${when}</span><star-rating value="4"></star-rating></div></div></li>`);

const screens = {
  home: () => AppBar('모루', { count: 3 }) + `<main>
    <section class="hero" data-component="Hero"><div><strong>오늘은 고사리에<br>물을 주는 날이에요</strong><span>습도 48% · 맑음</span></div></section>
    <div class="chips" data-component="Chips">${['전체', '물 주기', '분갈이', '햇빛이 필요한 식물', '새로 온 식물'].map((c, i) => `<button class="chip ${i ? '' : 'on'}">${c}</button>`).join('')}</div>
    <section class="section"><h2>이번 주 할 일</h2><ul>${plants.slice(0, 2).map(PlantCard).join('')}</ul></section>
    <section class="section reveal"><h2>물 준 횟수</h2><div class="card" style="padding:16px"><canvas width="652" height="240" style="width:326px;height:120px"></canvas></div></section>
  </main>` + TabBar('home'),
  list: () => AppBar('내 식물') + `<main><section class="section"><h2>모두 ${plants.length}그루</h2><ul>${[...plants, ...plants].map(PlantCard).join('')}</ul></section></main>` + TabBar('list'),
  detail: () => AppBar('몬스테라', { back: true }) + `<main>
    <img src="pictures/monstera.svg" alt="" style="display:block;width:100%;height:280px;object-fit:cover">
    <section class="section"><h2>돌보는 법</h2><div class="card note">잎이 <b>갈라지기 시작하면</b> 빛이 충분하다는 뜻이에요. 물은 <b>겉흙이 마른 뒤</b> 듬뿍 주고, 받침에 고인 물은 바로 버립니다. 자세한 내용은 <a href="#guide">돌보기 안내</a>에서 볼 수 있어요.</div></section>
    <section class="section"><h2>기록</h2><div class="card">${['물 주기', '잎 닦기', '비료'].map((t, i) => `<div class="row"><span>${t}</span><span style="color:var(--color-ink-soft)">${i * 4 + 2}일 전</span></div>`).join('')}</div></section>
  </main><div class="bottom-action"><button class="button wide" data-component="Button">물 줬어요</button></div>
  <dialog data-component="Dialog"><h2>기록을 지울까요?</h2><p>지운 기록은 되돌릴 수 없어요. 사진 4장도 함께 지워집니다.</p><div class="buttons"><button class="button quiet" data-component="Button">취소</button><button class="button" data-component="Button">지우기</button></div></dialog>`,
  form: () => AppBar('식물 등록', { back: true }) + `<main><section class="section"><form>
    <label class="field"><span class="need">이름</span><input name="name"></label>
    <label class="field"><span>산 곳</span><input name="shop" placeholder="예: 동네 꽃집"></label>
    <label class="field"><span class="need">종류</span><select name="kind"><option>고르세요</option><option>관엽식물</option><option>선인장</option></select><div class="error">종류를 골라 주세요.</div></label>
    <label class="field"><span>메모</span><textarea name="memo" placeholder="받은 날, 놓을 자리"></textarea></label>
    <label class="check"><input type="checkbox" name="alarm">물 주는 날 알려 주기</label>
    <label class="check"><input type="radio" name="light" value="a">밝은 창가</label>
    <label class="check"><input type="radio" name="light" value="b">그늘</label>
  </form></section></main><div class="bottom-action"><button class="button wide" data-component="Button">저장</button></div>`,
  user: () => localStorage.getItem('session') ? AppBar('내 정보') + `<main><section class="section" style="display:flex;gap:16px;align-items:center"><div class="avatar">모</div><div><h3 style="font-size:20px">모루지기</h3><div style="color:var(--color-ink-soft);font-size:13px;text-transform:uppercase;letter-spacing:.08em">member no. 0042</div></div></section>
    <section class="section"><div class="card stats"><div><strong>12</strong><span>식물</span></div><div><strong>1,284</strong><span>물 준 횟수</span></div><div><strong>97%</strong><span>건강</span></div></div></section>
    <section class="section"><h2>설정</h2><div class="card"><div class="row"><span style="display:flex;gap:8px;align-items:center"><i class="mask-icon"></i>물 주기 알림</span><button class="switch on" aria-label="물 주기 알림"></button></div><div class="row"><span>주간 소식</span><button class="switch" aria-label="주간 소식"></button></div></div></section>
    <section class="section"><h2>추천을 불러오는 중</h2><div class="skeleton" style="width:80%"></div><div class="skeleton" style="width:55%;margin-top:8px"></div></section></main>` + TabBar('user') : '<main class="section"><h2>로그인이 필요해요</h2></main>',
};

function draw() {
  const name = new URLSearchParams(location.search).get('screen') || 'home';
  document.getElementById('app').innerHTML = `<div class="screen" data-screen="${name}">${(screens[name] || screens.home)()}</div>`;
  const f = document.querySelector('form');
  if (f) { f.name.value = '거실 고사리'; f.alarm.checked = true; f.light.value = 'b'; }
  const c = document.querySelector('canvas');
  if (c) { const g = c.getContext('2d'); g.scale(2, 2); [40, 72, 55, 96, 60, 84, 30].forEach((v, i) => { g.fillStyle = i === 3 ? '#1f6f54' : '#b9dccb'; g.fillRect(i * 46 + 8, 110 - v, 28, v); }); }
  if (new URLSearchParams(location.search).get('dialog')) document.querySelector('dialog')?.showModal();
  const io = new IntersectionObserver((es) => es.forEach((e) => e.isIntersecting && e.target.classList.add('seen')));
  document.querySelectorAll('.reveal').forEach((e) => io.observe(e));
}
draw();
