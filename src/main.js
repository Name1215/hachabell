import './style.css';
import { distance, stopSpacing, alertRadius, createTracker, createSubwayTimer, nearestStop, demoStart } from './geo.js';
import { buildIndex, search, highlight, esc } from './search.js';
import * as alarm from './alarm.js';

const $ = (id) => document.getElementById(id);

// 저장 (8장): 실패해도 앱은 동작
const store = {
  get(key, fallback) {
    try {
      const v = localStorage.getItem(`hachabell:${key}`);
      return v == null ? fallback : JSON.parse(v);
    } catch {
      return fallback;
    }
  },
  set(key, value) {
    try {
      localStorage.setItem(`hachabell:${key}`, JSON.stringify(value));
    } catch {
      /* 저장 공간 없음, 사생활 보호 모드 등 */
    }
  },
};

const settings = {
  n: store.get('n', 2) === 1 ? 1 : 2,
  drowsy: store.get('drowsy', true) !== false,
  tab: store.get('tab', 'geo') === 'timer' ? 'timer' : 'geo',
  sound: alarm.SOUNDS[store.get('sound', alarm.DEFAULT_SOUND)] ? store.get('sound', alarm.DEFAULT_SOUND) : alarm.DEFAULT_SOUND,
};
let recents = store.get('recents', []);
if (!Array.isArray(recents)) recents = [];

let stops = [];
let entries = [];
let dest = null; // { name, label, sub, lat, lng, kind, S }
let filter = 'all';
let here = null;
let askedHere = false;
let demo = false;
let run = null; // 실행 중인 알림 상태
let timerKnown = 5;

const DEMO_SPEEDUP = 10;
const DEMO_TICK_MS = 500;

// 표시 형식

function fmtDist(m) {
  if (m == null || !Number.isFinite(m)) return '–';
  if (m < 1000) return `${Math.max(10, Math.round(m / 10) * 10)}m`;
  return `${(m / 1000).toFixed(m < 10000 ? 1 : 0)}km`;
}
function fmtMinutes(min) {
  if (min == null || !Number.isFinite(min)) return '–';
  if (min < 1) return '1분 내';
  if (min < 60) return `${Math.round(min)}분`;
  return `${Math.floor(min / 60)}시간 ${Math.round(min % 60)}분`;
}
const kakaoMap = (name, lat, lng) => `https://map.kakao.com/link/map/${encodeURIComponent(name)},${lat},${lng}`;
const kakaoTo = (name, lat, lng) => `https://map.kakao.com/link/to/${encodeURIComponent(name)},${lat},${lng}`;
const kindTag = (kind) => (kind === 's' ? '<span class="tag tag-s">지하철</span>' : '<span class="tag tag-b">버스</span>');
const clamp01 = (v) => Math.min(1, Math.max(0, v || 0));

// 상태 카드

function setBoard({ label, num = '–', unit = '정거장 남음', progress = 0, dist = '–', eta = '–', acc = '–', accBad = false, accLabel = '위치 정확도' }) {
  if (label != null) $('statusLabel').textContent = label;
  $('countNum').textContent = num;
  $('countUnit').textContent = unit;
  $('progressBar').style.width = `${clamp01(progress) * 100}%`;
  $('statDist').textContent = dist;
  $('statEta').textContent = eta;
  $('statAcc').textContent = acc;
  $('statAcc').classList.toggle('bad', accBad);
  $('statAccLabel').textContent = accLabel;
}

function setNotice(text) {
  $('notice').textContent = text || '';
  $('notice').hidden = !text;
}

function renderIdle() {
  if (run) return;
  if (settings.tab === 'timer') {
    const station = $('tStation').value.trim();
    setBoard({
      label: station ? `${station}까지` : '남은 역 수를 넣고 시작하세요',
      num: String(timerKnown),
      unit: '역 남음',
      accLabel: '방식',
      acc: '타이머',
      eta: fmtMinutes(timerKnown * Number($('tInterval').value)),
    });
  } else if (dest) {
    setBoard({ label: `${dest.label}까지`, dist: here ? fmtDist(distance(here.lat, here.lng, dest.lat, dest.lng)) : '–' });
  } else {
    setBoard({ label: '목적지를 골라주세요' });
  }
}

// 데이터

async function loadData() {
  try {
    const res = await fetch(`${import.meta.env.BASE_URL}data/stops.json`);
    if (!res.ok) throw new Error(res.status);
    const raw = await res.json();
    stops = raw.map(([name, lat, lng, kind, aux, id]) => ({ name, lat, lng, kind, aux, id }));
    entries = buildIndex(stops);
    const nb = entries.filter((e) => e.kind === 'b').length;
    const ns = entries.length - nb;
    $('searchHint').textContent = `버스 정류장 ${nb.toLocaleString()}개, 지하철역 ${ns.toLocaleString()}개에서 찾아요`;
    $('stationList').innerHTML = entries
      .filter((e) => e.kind === 's')
      .map((e) => `<option value="${esc(e.label)}"></option>`)
      .join('');
    if (document.activeElement === $('q')) renderSuggest();
  } catch {
    $('searchHint').textContent = '정류장 데이터를 불러오지 못했어요. 새로고침해 주세요.';
  }
}

// 검색 자동완성

let results = [];
let active = -1;

function askHere() {
  if (askedHere || here || !navigator.geolocation) return;
  askedHere = true;
  navigator.geolocation.getCurrentPosition(
    (p) => {
      here = { lat: p.coords.latitude, lng: p.coords.longitude };
      if (document.activeElement === $('q')) renderSuggest();
      renderIdle();
    },
    () => {},
    { enableHighAccuracy: false, maximumAge: 60000, timeout: 10000 },
  );
}

function renderSuggest() {
  const q = $('q').value;
  const list = $('suggest');
  active = -1;
  let html = '';

  if (!q.trim()) {
    const rec = recents.filter((r) => filter === 'all' || r.kind === filter);
    results = rec.map((r) => ({ entry: r, dist: here ? distance(here.lat, here.lng, r.lat, r.lng) : null }));
    if (results.length) html = '<li class="head" role="presentation">최근 목적지</li>';
  } else if (!entries.length) {
    results = [];
    html = '<li class="empty" role="presentation">데이터를 불러오는 중이에요…</li>';
  } else {
    results = search(entries, q, { filter, here });
    if (!results.length) html = '<li class="empty" role="presentation">찾는 곳이 없어요. 이름을 조금만 넣어보세요.</li>';
  }

  html += results
    .map(
      ({ entry: e, dist }, i) => `<li role="option" id="opt-${i}" data-i="${i}" aria-selected="false">
        ${kindTag(e.kind)}
        <span class="nm">${highlight(e.label, q)}</span>
        <span class="d">${dist != null ? fmtDist(dist) : ''}</span>
        ${e.sub ? `<span class="sub">${esc(e.sub)}</span>` : ''}
      </li>`,
    )
    .join('');

  list.innerHTML = html;
  const open = html !== '' && document.activeElement === $('q');
  list.hidden = !open;
  $('q').setAttribute('aria-expanded', String(open));
  $('q').removeAttribute('aria-activedescendant');
}

function moveActive(delta) {
  if (!results.length) return;
  active = (active + delta + results.length) % results.length;
  $('suggest')
    .querySelectorAll('li[role=option]')
    .forEach((li, i) => li.setAttribute('aria-selected', String(i === active)));
  $(`opt-${active}`)?.scrollIntoView({ block: 'nearest' });
  $('q').setAttribute('aria-activedescendant', `opt-${active}`);
}

function closeSuggest() {
  $('suggest').hidden = true;
  $('q').setAttribute('aria-expanded', 'false');
}

function chooseDest(e) {
  const S = Number.isFinite(e.S) ? e.S : stopSpacing(stops, e);
  dest = { name: e.name, label: e.label, sub: e.sub || '', lat: e.lat, lng: e.lng, kind: e.kind, S };
  recents = [dest, ...recents.filter((r) => !(r.label === dest.label && r.lat === dest.lat && r.lng === dest.lng))].slice(0, 5);
  store.set('recents', recents);
  $('q').value = '';
  closeSuggest();
  $('q').blur();
  renderDestCard();
  renderIdle();
}

function renderDestCard() {
  const card = $('destCard');
  if (!dest) {
    card.hidden = true;
    return;
  }
  const radius = alertRadius(settings.n, dest.S);
  card.innerHTML = `
    <div class="dest-top">${kindTag(dest.kind)}<strong>${esc(dest.label)}</strong>
      <button type="button" class="link-btn" id="changeDest">변경</button></div>
    <p class="sub">${esc(dest.sub)}</p>
    <p class="calc">${dest.kind === 's' ? '역' : '정류장'} 간격 약 <b>${fmtDist(dest.S)}</b> · 남은 거리 <b>${fmtDist(radius)}</b>부터 알람</p>
    <a href="${kakaoMap(dest.label, dest.lat, dest.lng)}" target="_blank" rel="noopener">카카오맵에서 보기 ↗</a>`;
  card.hidden = false;
  $('changeDest').addEventListener('click', () => {
    if (!run) $('q').focus();
  });
}

// 알람 소리 고르기

function renderSounds() {
  $('soundList').innerHTML = Object.entries(alarm.SOUNDS)
    .map(
      ([id, s]) => `<label class="sound">
        <input type="radio" name="sound" value="${id}" ${id === settings.sound ? 'checked' : ''} />
        <span class="txt"><b>${esc(s.name)}</b><small>${esc(s.desc)}</small></span>
        ${s.silent ? '' : `<button type="button" class="play" data-sound="${id}" aria-label="${esc(s.name)} 미리 듣기">▶</button>`}
      </label>`,
    )
    .join('');
}

// 알림 화면 (울리는 동안에도 남은 정거장, 거리, 시간이 계속 바뀜)

function updateAlarmOverlay({ num, unit, meta, progress, arrived }) {
  const ov = $('alarmOverlay');
  if (ov.hidden) return;
  $('alarmTitle').textContent = arrived ? '지금 내리세요' : '곧 내려요';
  $('alarmNum').textContent = num;
  $('alarmUnit').textContent = unit;
  $('alarmMeta').textContent = meta;
  $('alarmProgress').style.width = `${clamp01(progress) * 100}%`;
  ov.classList.toggle('arrived', !!arrived);
}

function showAlarm(info) {
  $('passedOverlay').hidden = true;
  $('alarmDest').textContent = run?.label || '';
  $('alarmOverlay').hidden = false;
  $('statusCard').classList.add('alerting');
  updateAlarmOverlay(info);
  alarm.start({
    continuous: settings.drowsy,
    sound: settings.sound,
    speech: `곧 ${run?.label || '목적지'}입니다. 내릴 준비하세요.`,
  });
  $('muteBtn').focus();
}

function showPassed(detail, back) {
  $('alarmOverlay').hidden = true;
  $('passedDesc').textContent = detail;
  const link = $('backLink');
  if (back) {
    link.href = kakaoTo(back.label, back.lat, back.lng);
    link.hidden = false;
  } else link.hidden = true;
  $('passedOverlay').hidden = false;
  alarm.start({ continuous: settings.drowsy, sound: settings.sound });
  $('endBtn').focus();
}

function muteAlarm() {
  alarm.stop();
  $('alarmOverlay').hidden = true;
}

// 실행 상태

function setRunning(on) {
  $('startBtn').hidden = on;
  $('stopBtn').hidden = !on;
  $('arrivedBtn').hidden = !(on && run?.type === 'timer');
  for (const b of document.querySelectorAll('.tabs button, .seg button, #tMinus, #tPlus')) b.disabled = on;
  for (const id of ['demo', 'q', 'tStation', 'tInterval']) $(id).disabled = on;
}

function stopAll() {
  if (run) {
    if (run.watch != null) navigator.geolocation.clearWatch(run.watch);
    clearInterval(run.demoTimer);
    clearInterval(run.tick);
  }
  run = null;
  alarm.stop();
  alarm.keepAwake(false);
  $('alarmOverlay').hidden = true;
  $('passedOverlay').hidden = true;
  $('statusCard').classList.remove('alerting');
  setNotice('');
  setRunning(false);
  renderIdle();
}

const KEEP_SCREEN = '화면을 켜둔 채로 두세요. 화면이 꺼지거나 다른 앱으로 가면 추적이 멈출 수 있어요.';

function start() {
  if (settings.tab === 'timer') startTimer();
  else startGeo();
}

// 위치로 알림

function startGeo() {
  if (!dest) {
    $('searchHint').textContent = '먼저 내릴 정류장이나 역을 골라주세요.';
    $('q').focus();
    return;
  }
  alarm.unlock(); // 사용자 터치 순간에 소리 권한 열기
  alarm.keepAwake(true);
  run = {
    type: 'geo',
    label: dest.label,
    dest,
    tracker: createTracker({ dest, S: dest.S, N: settings.n }),
    watch: null,
    demoTimer: null,
    notes: [KEEP_SCREEN],
  };
  setRunning(true);
  setBoard({ label: `${dest.label}까지 · 위치 찾는 중`, dist: '…', eta: '…', acc: '…' });
  setNotice(run.notes.join('\n'));

  if (demo) startDemoGeo();
  else if (!navigator.geolocation) {
    stopAll();
    setNotice('이 브라우저는 위치 기능을 지원하지 않아요. 시연 모드나 지하철 타이머를 써보세요.');
  } else {
    run.watch = navigator.geolocation.watchPosition(onPosition, onPositionError, {
      enableHighAccuracy: true,
      maximumAge: 3000,
      timeout: 20000,
    });
  }
}

function onPosition(p) {
  feed({
    lat: p.coords.latitude,
    lng: p.coords.longitude,
    accuracy: p.coords.accuracy,
    speed: p.coords.speed,
    time: p.timestamp || Date.now(),
  });
}

function onPositionError(err) {
  if (!run) return;
  if (err.code === 1) {
    stopAll();
    setNotice(
      '위치 권한이 꺼져 있어요.\n' +
        '아이폰: 설정 → 개인정보 보호 및 보안 → 위치 서비스 → Safari 웹 사이트 → 앱을 사용하는 동안\n' +
        '안드로이드: 주소창 왼쪽 아이콘 → 권한 → 위치 허용\n' +
        '허용이 어려우면 시연 모드로 동작을 볼 수 있어요.',
    );
  } else {
    setBoard({ label: `${run.label}까지 · 위치 기다리는 중`, dist: '…', eta: '…', acc: '…' });
  }
}

function feed(pos) {
  if (!run || run.type !== 'geo') return;
  const r = run.tracker.update(pos);
  const label = run.label;
  const passed = run.tracker.state.passed;
  const eta = r.eta != null ? fmtMinutes(r.eta / 60) : r.stopped ? '멈춰 있음' : '–';

  let status;
  if (!r.accurate) status = `${label}까지 · 위치가 부정확해요`;
  else if (passed) status = `${label}을(를) 지나쳤어요`;
  else if (r.remaining === 0) status = `곧 ${label}입니다`;
  else status = `${label}까지`;

  setBoard({
    label: status,
    num: String(r.remaining),
    progress: r.progress,
    dist: fmtDist(r.dist),
    eta,
    acc: r.accuracy != null ? `±${Math.round(r.accuracy)}m` : '–',
    accBad: !r.accurate,
  });

  const arrived = r.remaining === 0;
  const overlayInfo = {
    num: arrived ? fmtDist(r.dist) : String(r.remaining),
    unit: arrived ? '남음' : '정거장 남음',
    meta: arrived ? '정류장에 거의 왔어요' : `${fmtDist(r.dist)} · ${eta === '–' ? '시간 계산 중' : `약 ${eta}`}`,
    progress: r.progress,
    arrived,
  };
  updateAlarmOverlay(overlayInfo);

  if (!$('passedOverlay').hidden) {
    $('passedDesc').textContent = passedDetail(pos, r.dist);
  }

  for (const ev of r.events) {
    if (ev === 'alert') showAlarm(overlayInfo);
    if (ev === 'passed') showPassed(passedDetail(pos, r.dist), run.dest);
    if (ev === 'underground') {
      run.notes = [...run.notes, '위치가 계속 부정확해요. 땅속이라면 지하철 타이머를 써보세요.'];
      setNotice(run.notes.join('\n'));
    }
  }
}

function passedDetail(pos, dist) {
  const near = nearestStop(stops, pos.lat, pos.lng);
  const nearName = near ? (near.stop.kind === 's' ? `${near.stop.name}역` : near.stop.name) : null;
  return (nearName ? `지금 가장 가까운 곳: ${nearName} (${fmtDist(near.dist)})\n` : '') + `목적지에서 ${fmtDist(dist)} 떨어져 있어요`;
}

// 시연 모드 (7-8)

function startDemoGeo() {
  const d = run.dest;
  const start = demoStart(stops, d, (settings.n + 3) * d.S);
  const total = distance(start.lat, start.lng, d.lat, d.lng);
  const speed = d.kind === 's' ? 11 : 8.3;
  const startLabel = start.kind === 's' && start.name !== '가상 출발지' ? `${start.name}역` : start.name;
  run.notes = [`시연 출발지: ${startLabel} (목적지까지 직선 ${fmtDist(total)}, 10배 속도)`, KEEP_SCREEN];
  setNotice(run.notes.join('\n'));

  let traveled = 0;
  let simTime = Date.now();
  const step = () => {
    const f = traveled / total;
    feed({
      lat: start.lat + (d.lat - start.lat) * f,
      lng: start.lng + (d.lng - start.lng) * f,
      accuracy: 8,
      speed,
      time: simTime,
    });
    if (traveled > total + 2.5 * d.S) {
      clearInterval(run?.demoTimer);
      return;
    }
    traveled += speed * (DEMO_TICK_MS / 1000) * DEMO_SPEEDUP;
    simTime += DEMO_TICK_MS * DEMO_SPEEDUP;
  };
  step();
  run.demoTimer = setInterval(step, DEMO_TICK_MS);
}

// 지하철 타이머 (7-7)

function startTimer() {
  alarm.unlock();
  alarm.keepAwake(true);
  const station = $('tStation').value.trim();
  const entry = station ? entries.find((e) => e.kind === 's' && (e.label === station || e.name === station)) : null;
  const interval = Number($('tInterval').value);
  run = {
    type: 'timer',
    label: station || '내릴 역',
    entry,
    timer: createSubwayTimer({ known: timerKnown, interval, N: settings.n, now: Date.now(), speedup: demo ? DEMO_SPEEDUP : 1 }),
    tick: null,
  };
  setRunning(true);
  setNotice(demo ? `시연 모드: 시간이 10배 빠르게 흘러요.\n${KEEP_SCREEN}` : KEEP_SCREEN);
  tickTimer();
  run.tick = setInterval(tickTimer, 500);
}

function tickTimer() {
  if (!run || run.type !== 'timer') return;
  const r = run.timer.check(Date.now());
  // 추정치라 반올림해서 약 N역으로 보여줌 (알림은 e ≤ N+0.1에서 울림)
  const left = Math.max(0, Math.round(r.estimate));
  const passed = r.estimate <= -0.6;
  const eta = fmtMinutes(r.minutesLeft);

  setBoard({
    label: passed ? `${run.label}을(를) 지나쳤어요` : left === 0 ? `곧 ${run.label}입니다` : `${run.label}까지`,
    num: String(left),
    unit: '역 남음',
    progress: r.progress,
    dist: '–',
    eta,
    accLabel: '방식',
    acc: '타이머',
  });

  const info = {
    num: String(left),
    unit: '역 남음',
    meta: left === 0 ? '다음 역에서 내리세요' : `약 ${eta}`,
    progress: r.progress,
    arrived: left === 0,
  };
  updateAlarmOverlay(info);

  for (const ev of r.events) {
    if (ev === 'alert') showAlarm(info);
    if (ev === 'passed') showPassed('예상 시간이 지났어요.\n다음 역에서 내려 반대 방향 열차를 타세요.', run.entry);
  }
}

// 이벤트 연결

$('startBtn').addEventListener('click', start);
$('stopBtn').addEventListener('click', stopAll);
$('arrivedBtn').addEventListener('click', () => {
  if (run?.type !== 'timer') return;
  run.timer.arrived(Date.now());
  tickTimer();
});
$('muteBtn').addEventListener('click', muteAlarm);
$('getOffBtn').addEventListener('click', stopAll);
$('endBtn').addEventListener('click', stopAll);
$('backLink').addEventListener('click', () => alarm.stop());

$('q').addEventListener('input', renderSuggest);
$('q').addEventListener('focus', () => {
  askHere();
  renderSuggest();
});
$('q').addEventListener('blur', () => setTimeout(closeSuggest, 120));
$('q').addEventListener('keydown', (e) => {
  if (e.isComposing) return; // 한글 조합 중 엔터, 화살표 무시
  if (e.key === 'ArrowDown') {
    e.preventDefault();
    moveActive(1);
  } else if (e.key === 'ArrowUp') {
    e.preventDefault();
    moveActive(-1);
  } else if (e.key === 'Enter') {
    const pick = results[active >= 0 ? active : 0];
    if (pick) {
      e.preventDefault();
      chooseDest(pick.entry);
    }
  } else if (e.key === 'Escape') closeSuggest();
});
// pointerdown: blur보다 먼저 와서 목록이 닫히기 전에 고를 수 있음
$('suggest').addEventListener('pointerdown', (e) => {
  const li = e.target.closest('li[role=option]');
  if (!li) return;
  e.preventDefault();
  chooseDest(results[Number(li.dataset.i)].entry);
});

for (const b of document.querySelectorAll('.filters button')) {
  b.addEventListener('click', () => {
    filter = b.dataset.filter;
    for (const x of document.querySelectorAll('.filters button')) x.setAttribute('aria-pressed', String(x === b));
    $('q').focus();
    renderSuggest();
  });
}

function selectTab(tab) {
  settings.tab = tab;
  store.set('tab', tab);
  for (const b of document.querySelectorAll('.tabs button')) b.setAttribute('aria-selected', String(b.dataset.tab === tab));
  $('panelGeo').hidden = tab !== 'geo';
  $('panelTimer').hidden = tab !== 'timer';
  renderIdle();
}
for (const b of document.querySelectorAll('.tabs button')) b.addEventListener('click', () => selectTab(b.dataset.tab));

function selectN(n) {
  settings.n = n;
  store.set('n', n);
  for (const b of document.querySelectorAll('.seg button')) b.setAttribute('aria-pressed', String(Number(b.dataset.n) === n));
  renderDestCard();
}
for (const b of document.querySelectorAll('.seg button')) b.addEventListener('click', () => selectN(Number(b.dataset.n)));

$('soundList').addEventListener('change', (e) => {
  if (e.target.name !== 'sound') return;
  settings.sound = e.target.value;
  store.set('sound', settings.sound);
});
$('soundList').addEventListener('click', (e) => {
  const btn = e.target.closest('.play');
  if (!btn) return;
  e.preventDefault(); // label 안이라 라디오가 같이 바뀌지 않게 막고 직접 고름
  const id = btn.dataset.sound;
  const radio = $('soundList').querySelector(`input[value="${id}"]`);
  if (radio && !radio.checked) {
    radio.checked = true;
    settings.sound = id;
    store.set('sound', id);
  }
  alarm.preview(id);
});

$('drowsy').checked = settings.drowsy;
$('drowsy').addEventListener('change', () => {
  settings.drowsy = $('drowsy').checked;
  store.set('drowsy', settings.drowsy);
});
$('demo').addEventListener('change', () => {
  demo = $('demo').checked;
  $('demoChip').hidden = !demo;
});

$('tMinus').addEventListener('click', () => {
  timerKnown = Math.max(1, timerKnown - 1);
  $('tKnown').textContent = timerKnown;
  renderIdle();
});
$('tPlus').addEventListener('click', () => {
  timerKnown = Math.min(40, timerKnown + 1);
  $('tKnown').textContent = timerKnown;
  renderIdle();
});
$('tInterval').addEventListener('change', renderIdle);
$('tStation').addEventListener('input', renderIdle);

// 시작
renderSounds();
selectN(settings.n);
selectTab(settings.tab);
loadData();
