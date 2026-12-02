// 거리, 정류장 간격, 남은 정거장, 지나침 감지, 지하철 타이머 계산
// 화면과 분리된 순수 계산이라 node --test 로 바로 테스트할 수 있음

const EARTH_R = 6371008.8;
const toRad = (d) => (d * Math.PI) / 180;

/** 하버사인 공식, 미터 */
export function distance(lat1, lng1, lat2, lng2) {
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_R * Math.asin(Math.min(1, Math.sqrt(a)));
}

export const SPACING = {
  b: { min: 250, max: 1200, fallback: 500 },
  s: { min: 500, max: 2500, fallback: 1000 },
};

/** 위도, 경도 기준으로 반경 r 미터를 대략 감싸는 사각형 (빠른 사전 필터용) */
function bbox(lat, lng, r) {
  const dLat = r / 111320;
  const dLng = r / (111320 * Math.cos(toRad(lat)));
  return { minLat: lat - dLat, maxLat: lat + dLat, minLng: lng - dLng, maxLng: lng + dLng };
}
const inBox = (s, b) => s.lat >= b.minLat && s.lat <= b.maxLat && s.lng >= b.minLng && s.lng <= b.maxLng;

/**
 * 7-1. 정류장 간격 S
 * 목적지와 같은 종류, 반경 2.5km 안의 정류장마다 이름이 다른 가장 가까운 정류장까지 거리를 재고 중앙값을 씀
 */
export function stopSpacing(stops, dest, radius = 2500) {
  const rule = SPACING[dest.kind];
  // 반경 끝 정류장의 이웃도 찾을 수 있게 이웃 후보는 조금 더 넓게
  const poolR = radius + 1500;
  const box = bbox(dest.lat, dest.lng, poolR);
  const near = [];
  const pool = [];
  for (const s of stops) {
    if (s.kind !== dest.kind || !inBox(s, box)) continue;
    const d = distance(dest.lat, dest.lng, s.lat, s.lng);
    if (d <= poolR) pool.push(s);
    if (d <= radius) near.push(s);
  }
  const gaps = [];
  for (const a of near) {
    let best = Infinity;
    for (const b of pool) {
      if (b.name === a.name) continue; // 길 건너편 같은 이름 정류장 제외
      const d = distance(a.lat, a.lng, b.lat, b.lng);
      if (d < best) best = d;
    }
    if (best < Infinity) gaps.push(best);
  }
  if (gaps.length < 2) return rule.fallback;
  gaps.sort((x, y) => x - y);
  const m = gaps.length >> 1;
  const median = gaps.length % 2 ? gaps[m] : (gaps[m - 1] + gaps[m]) / 2;
  // 하한보다 작으면 추정 실패로 보고 기본값 사용
  // (서울은 출구별 정류장, 교차로 건너편 정류장이 촘촘해서 가장 가까운 이웃이 60~90m로 나옴. 실제 노선상 간격이 아님)
  if (median < rule.min) return rule.fallback;
  return Math.round(Math.min(rule.max, median));
}

/** 7-3. 남은 정거장 수 */
export const remainingStops = (dist, S) => Math.max(0, Math.ceil((dist - 0.3 * S) / S));

/** 7-3. 알림 반경: N정거장 전 */
export const alertRadius = (N, S) => N * S + 0.25 * S;

/** 7-2. 이보다 정확도가 나쁘면 알림 판단에서 뺌 */
export const accuracyLimit = (S) => Math.max(150, 0.6 * S);

/** 7-4. 지나쳤다고 볼 만큼 멀어진 거리 */
export const passMargin = (S) => Math.max(300, 0.7 * S);

export const STOPPED_SPEED = 1.5;
export const PASS_MIN_SPEED = 4;
export const UNDERGROUND_HINT_MS = 20000;

/**
 * 위치 추적 상태 머신. update()에 위치를 넣으면 화면에 그릴 값과 이벤트를 돌려줌
 * 이벤트: 'alert' (곧 내려요), 'passed' (지나침), 'underground' (계속 부정확)
 */
export function createTracker({ dest, S, N }) {
  const radius = alertRadius(N, S);
  const st = {
    minDist: Infinity,
    startDist: null,
    speed: null,
    last: null,
    alerted: false,
    passed: false,
    inaccurateSince: null,
    hinted: false,
  };

  function update({ lat, lng, accuracy = null, speed = null, time }) {
    const dist = distance(lat, lng, dest.lat, dest.lng);
    const accurate = accuracy == null || accuracy <= accuracyLimit(S);
    const events = [];

    if (accurate) {
      st.inaccurateSince = null;
      // 속도: 기기가 주면 그 값, 아니면 직전 위치와 시간차로 계산, 지수평균
      let v = Number.isFinite(speed) && speed >= 0 ? speed : null;
      if (v == null && st.last) {
        const dt = (time - st.last.time) / 1000;
        if (dt > 0.5) v = distance(st.last.lat, st.last.lng, lat, lng) / dt;
      }
      if (v != null) st.speed = st.speed == null ? v : st.speed * 0.6 + v * 0.4;
      st.last = { lat, lng, time };

      if (st.startDist == null) st.startDist = dist;
      st.minDist = Math.min(st.minDist, dist);

      if (!st.alerted && dist <= radius) {
        st.alerted = true;
        events.push('alert');
      }
      if (
        !st.passed &&
        st.minDist <= radius &&
        dist - st.minDist >= passMargin(S) &&
        (st.speed ?? 0) >= PASS_MIN_SPEED
      ) {
        st.passed = true;
        events.push('passed');
      }
    } else {
      if (st.inaccurateSince == null) st.inaccurateSince = time;
      if (!st.hinted && time - st.inaccurateSince > UNDERGROUND_HINT_MS) {
        st.hinted = true;
        events.push('underground');
      }
    }

    const eta = st.speed != null && st.speed >= STOPPED_SPEED ? dist / st.speed : null;
    const progress = st.startDist ? Math.min(1, Math.max(0, 1 - dist / st.startDist)) : 0;
    return {
      dist,
      remaining: remainingStops(dist, S),
      speed: st.speed,
      stopped: st.speed != null && st.speed < STOPPED_SPEED,
      eta,
      accurate,
      accuracy,
      progress,
      events,
    };
  }

  return { update, state: st, radius };
}

/**
 * 7-7. 지하철 타이머. 시간 단위는 ms, interval은 분
 * speedup은 시연 모드 배속
 */
export function createSubwayTimer({ known, interval, N, now, speedup = 1 }) {
  const initial = known;
  let k = known;
  let base = now;
  let alerted = false;
  let passed = false;

  const estimate = (t) => k - ((t - base) * speedup) / 60000 / interval;

  /** 역에 섰어요 */
  function arrived(t) {
    const e = estimate(t);
    let next = k - 1;
    if (e < next - 1) next = Math.round(e) + 0; // 버튼을 빼먹은 경우 (+0은 -0 방지)
    k = next;
    base = t;
  }

  function check(t) {
    const e = estimate(t);
    const events = [];
    if (!alerted && e <= N + 0.1) {
      alerted = true;
      events.push('alert');
    }
    if (!passed && e <= -0.6) {
      passed = true;
      events.push('passed');
    }
    return {
      estimate: e,
      remaining: Math.max(0, Math.ceil(e - 1e-9)),
      minutesLeft: Math.max(0, e * interval),
      progress: initial > 0 ? Math.min(1, Math.max(0, 1 - e / initial)) : 1,
      events,
    };
  }

  return { estimate, arrived, check, get known() { return k; } };
}

/** 지금 위치에서 가장 가까운 정류장 */
export function nearestStop(stops, lat, lng, kind = null) {
  let best = null;
  let bestD = Infinity;
  for (const s of stops) {
    if (kind && s.kind !== kind) continue;
    // 위도 차이만으로도 이미 멀면 건너뜀
    if (Math.abs(s.lat - lat) * 111320 > bestD) continue;
    const d = distance(lat, lng, s.lat, s.lng);
    if (d < bestD) {
      bestD = d;
      best = s;
    }
  }
  return best ? { stop: best, dist: bestD } : null;
}

/** 7-8. 시연 출발지: 같은 종류 정류장 중 목적지까지 거리가 target에 가장 가까운 곳 */
export function demoStart(stops, dest, target) {
  const box = bbox(dest.lat, dest.lng, target * 1.5);
  let best = null;
  let bestGap = Infinity;
  for (const s of stops) {
    if (s.kind !== dest.kind || s.name === dest.name || !inBox(s, box)) continue;
    const gap = Math.abs(distance(dest.lat, dest.lng, s.lat, s.lng) - target);
    if (gap < bestGap) {
      bestGap = gap;
      best = s;
    }
  }
  if (best) return best;
  // 주변에 정류장이 없으면 남쪽으로 target만큼 떨어진 가상 지점
  return { name: '가상 출발지', lat: dest.lat - target / 111320, lng: dest.lng, kind: dest.kind };
}
