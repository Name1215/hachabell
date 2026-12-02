import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  distance,
  stopSpacing,
  remainingStops,
  alertRadius,
  createTracker,
  createSubwayTimer,
  nearestStop,
  demoStart,
} from '../src/geo.js';
import { buildIndex, search, highlight } from '../src/search.js';

const raw = JSON.parse(fs.readFileSync(new URL('../public/data/stops.json', import.meta.url)));
const stops = raw.map(([name, lat, lng, kind, aux, id]) => ({ name, lat, lng, kind, aux, id }));
const entries = buildIndex(stops);

// 서울시청 ↔ 강남역 직선거리 약 8.9km
test('하버사인 거리', () => {
  const d = distance(37.5663, 126.9779, 37.4979, 127.0276);
  assert.ok(d > 8700 && d < 9100, `got ${d}`);
  assert.equal(distance(37.5, 127, 37.5, 127), 0);
});

test('남은 정거장과 알림 반경', () => {
  const S = 500;
  assert.equal(remainingStops(0, S), 0);
  assert.equal(remainingStops(150, S), 0); // 0.3S 안이면 도착
  assert.equal(remainingStops(400, S), 1);
  assert.equal(remainingStops(1150, S), 2);
  assert.equal(remainingStops(1200, S), 3);
  assert.equal(alertRadius(2, S), 1125);
  assert.equal(alertRadius(1, S), 625);
});

test('정류장 간격 S: 실제 데이터에서 범위 안', () => {
  const gangnamBus = entries.find((e) => e.kind === 'b' && e.name === '강남역');
  const gangnamStation = entries.find((e) => e.kind === 's' && e.name === '강남');
  assert.ok(gangnamBus && gangnamStation, '강남역 데이터 있음');
  const sb = stopSpacing(stops, gangnamBus);
  const ss = stopSpacing(stops, gangnamStation);
  console.log(`  강남역 버스 S=${sb}m, 강남 지하철 S=${ss}m`);
  assert.ok(sb >= 250 && sb <= 1200);
  assert.ok(ss >= 500 && ss <= 2500);
});

test('지하철 이름 통일: 강남구청 / 강남구청역이 한 항목으로', () => {
  const r = search(entries, '강남구청', { filter: 's' });
  assert.equal(r.length, 1);
  assert.equal(r[0].entry.label, '강남구청역');
  assert.ok(r[0].entry.lines.length >= 2, r[0].entry.sub);
  assert.equal(search(entries, '서울역', { filter: 's' })[0].entry.label, '서울역');
});

test('정류장 간격 S: 표본 부족하면 기본값', () => {
  assert.equal(stopSpacing([], { lat: 35, lng: 129, kind: 'b' }), 500);
  assert.equal(stopSpacing([], { lat: 35, lng: 129, kind: 's' }), 1000);
});

/** 목적지를 향해 직선으로 달리다 지나치는 시뮬레이션 */
function simulate({ S, N, speed, from, past, accuracy = 10 }) {
  const dest = { lat: 37.5, lng: 127.0 };
  const tr = createTracker({ dest, S, N });
  const log = [];
  let t = 0;
  // 남쪽 from 미터에서 출발, 목적지 지나 past 미터까지
  for (let pos = -from; pos <= past; pos += speed * 5) {
    const r = tr.update({ lat: dest.lat + pos / 111320, lng: dest.lng, accuracy, speed, time: t });
    for (const ev of r.events) log.push({ ev, pos, remaining: r.remaining });
    t += 5000;
  }
  return log;
}

test('추적: 2정거장 전 알림 후 지나침 감지', () => {
  const S = 500;
  const log = simulate({ S, N: 2, speed: 8.3, from: 3000, past: 1500 });
  assert.deepEqual(log.map((l) => l.ev), ['alert', 'passed']);
  const alert = log[0];
  assert.ok(-alert.pos <= alertRadius(2, S) && -alert.pos > alertRadius(2, S) - 8.3 * 5, `alert at ${alert.pos}`);
  assert.ok(log[1].pos >= 300, '지나친 뒤 300m 이상 멀어졌을 때');
});

test('추적: 걸어가면(4m/s 미만) 지나침 아님', () => {
  const log = simulate({ S: 500, N: 2, speed: 1.4, from: 1500, past: 1000 });
  assert.deepEqual(log.map((l) => l.ev), ['alert']);
});

test('추적: 부정확한 위치는 알림 판단에서 제외, 20초 넘으면 안내', () => {
  const dest = { lat: 37.5, lng: 127.0 };
  const tr = createTracker({ dest, S: 500, N: 2 });
  let events = [];
  for (let t = 0; t <= 25000; t += 5000) events.push(...tr.update({ lat: 37.5, lng: 127.0, accuracy: 800, time: t }).events);
  assert.deepEqual(events, ['underground']);
});

test('추적: speed 없으면 위치 변화로 속도 계산', () => {
  const dest = { lat: 37.5, lng: 127.0 };
  const tr = createTracker({ dest, S: 500, N: 2 });
  tr.update({ lat: 37.49, lng: 127.0, accuracy: 10, time: 0 });
  const r = tr.update({ lat: 37.49 + 100 / 111320, lng: 127.0, accuracy: 10, time: 10000 });
  assert.ok(Math.abs(r.speed - 10) < 0.2, `speed ${r.speed}`);
  assert.ok(r.eta > 0);
});

test('지하철 타이머: 시간 흐름, 역에 섰어요, 알림, 지나침', () => {
  const min = 60000;
  const tm = createSubwayTimer({ known: 5, interval: 2, N: 2, now: 0 });
  assert.equal(tm.check(0).remaining, 5);
  assert.equal(tm.check(3 * min).estimate, 3.5);
  tm.arrived(3 * min); // 5 → 4
  assert.equal(tm.known, 4);
  tm.arrived(5 * min); // e=3 → 3
  assert.equal(tm.known, 3);
  // 버튼을 빼먹고 2역 지남: e = 3 - 7/2 = -0.5 < 3-1-1 → round(-0.5) = -0 → 0
  tm.arrived(12 * min);
  assert.equal(tm.known, 0);

  const tm2 = createSubwayTimer({ known: 4, interval: 2, N: 2, now: 0 });
  const evs = [];
  for (let t = 0; t <= 10 * min; t += 10000) evs.push(...tm2.check(t).events);
  assert.deepEqual(evs, ['alert', 'passed']);
});

test('지하철 타이머: 시연 10배속', () => {
  const tm = createSubwayTimer({ known: 5, interval: 2, N: 2, now: 0, speedup: 10 });
  assert.equal(tm.check(12000).estimate, 4); // 12초 × 10 = 2분
});

test('가장 가까운 정류장, 시연 출발지', () => {
  const st = entries.find((e) => e.kind === 's' && e.name === '강남');
  const n = nearestStop(stops, st.lat + 0.0001, st.lng, 's');
  assert.equal(n.stop.name, '강남');
  const S = stopSpacing(stops, st);
  const start = demoStart(stops, st, 5 * S);
  const d = distance(st.lat, st.lng, start.lat, start.lng);
  assert.ok(Math.abs(d - 5 * S) < S, `start ${start.name} ${Math.round(d)}m`);
});

test('검색: 강남역 입력하면 지하철 강남과 버스 강남역', () => {
  const r = search(entries, '강남역');
  assert.ok(r.length > 0);
  assert.equal(r[0].tier, 0);
  const labels = r.slice(0, 5).map((x) => `${x.entry.kind}:${x.entry.label}`);
  console.log('  ', labels.join(' | '));
  assert.ok(labels.includes('s:강남역'));
  assert.ok(labels.includes('b:강남역'));
});

test('검색: 환승역은 한 항목에 노선 여러 개', () => {
  const r = search(entries, '고속터미널', { filter: 's' });
  const g = r.find((x) => x.entry.name === '고속터미널');
  assert.ok(g, '고속터미널 있음');
  console.log('   고속터미널:', g.entry.sub);
  assert.ok(g.entry.lines.length >= 2);
  assert.equal(r.filter((x) => x.entry.name === '고속터미널').length, 1);
});

test('검색: 필터, 한 글자, 위치 기준 정렬, 빈 입력', () => {
  assert.ok(search(entries, '강', { filter: 'b' }).every((x) => x.entry.kind === 'b'));
  assert.equal(search(entries, '강').length, 30);
  assert.deepEqual(search(entries, '   '), []);
  const here = { lat: 37.5663, lng: 126.9779 }; // 시청
  const r = search(entries, '시청', { here });
  for (let i = 1; i < r.length; i++) if (r[i].tier === r[i - 1].tier) assert.ok(r[i].dist >= r[i - 1].dist);
});

test('강조 표시는 HTML 이스케이프', () => {
  assert.equal(highlight('강남역', '강남'), '<mark>강남</mark>역');
  assert.equal(highlight('<b>', 'x'), '&lt;b&gt;');
});
