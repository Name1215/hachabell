// 목적지 자동완성 검색
import { distance } from './geo.js';

/** 비교용 이름: 공백, 점, 괄호, 하이픈 제거, 소문자 */
export const norm = (s) => String(s ?? '').toLowerCase().replace(/[\s.·()\-_]/g, '');

// build-data에서 지하철역 이름 끝의 역을 떼어 저장함 (서울역 → 서울). 화면에는 붙여서 보여줌
const stationLabel = (name) => `${name}역`;

/**
 * 검색용 항목 만들기
 * 지하철은 같은 이름이고 1km 안에 있는 역(노선별로 따로 있는 환승역)을 하나로 묶음
 */
export function buildIndex(stops) {
  const entries = [];
  const stations = new Map();
  for (const s of stops) {
    if (s.kind === 's') {
      const list = stations.get(s.name) ?? [];
      let g = list.find((x) => distance(x.lat, x.lng, s.lat, s.lng) < 1000);
      if (!g) {
        g = { name: s.name, lat: s.lat, lng: s.lng, kind: 's', id: s.id, lines: [] };
        list.push(g);
        stations.set(s.name, list);
        entries.push(g);
      }
      if (s.aux && !g.lines.includes(s.aux)) g.lines.push(s.aux);
    } else {
      entries.push({ name: s.name, lat: s.lat, lng: s.lng, kind: 'b', id: s.id, aux: s.aux });
    }
  }
  for (const e of entries) {
    e.key = norm(e.name);
    e.label = e.kind === 's' ? stationLabel(e.name) : e.name;
    e.sub = e.kind === 's' ? e.lines.join(', ') : e.id ? `정류소번호 ${e.id}` : e.aux || '';
  }
  return entries;
}

/**
 * 검색. 등급: 0 이름이 같음, 1 앞부분이 같음, 2 포함
 * 같은 등급 안에서는 here(내 위치)가 있으면 가까운 순, 없으면 지하철 먼저, 짧은 이름 먼저
 */
export function search(entries, query, { filter = 'all', here = null, limit = 30 } = {}) {
  const q = norm(query);
  if (!q) return [];
  // 강남역 → 지하철 강남
  const qStation = q.length > 1 && q.endsWith('역') ? q.slice(0, -1) : q;

  const out = [];
  for (const e of entries) {
    if (filter !== 'all' && e.kind !== filter) continue;
    let tier = -1;
    const cands = e.kind === 's' ? [q, qStation] : [q];
    for (const c of cands) {
      let t = -1;
      if (e.key === c) t = 0;
      else if (e.key.startsWith(c)) t = 1;
      else if (e.key.includes(c)) t = 2;
      if (t >= 0 && (tier < 0 || t < tier)) tier = t;
    }
    if (tier < 0) continue;
    out.push({ entry: e, tier, dist: here ? distance(here.lat, here.lng, e.lat, e.lng) : null });
  }

  out.sort((a, b) => {
    if (a.tier !== b.tier) return a.tier - b.tier;
    if (here) return a.dist - b.dist;
    if (a.entry.kind !== b.entry.kind) return a.entry.kind === 's' ? -1 : 1;
    return a.entry.name.length - b.entry.name.length || a.entry.name.localeCompare(b.entry.name, 'ko');
  });
  return out.slice(0, limit);
}

const esc = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

/** 입력한 부분을 <mark>로 감싼 HTML */
export function highlight(label, query) {
  const q = String(query ?? '').trim();
  const tries = [q, q.endsWith('역') ? q.slice(0, -1) : null].filter(Boolean);
  for (const t of tries) {
    const i = label.indexOf(t);
    if (i >= 0) return esc(label.slice(0, i)) + '<mark>' + esc(label.slice(i, i + t.length)) + '</mark>' + esc(label.slice(i + t.length));
  }
  return esc(label);
}

export { esc };
