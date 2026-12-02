// 알람 소리, 진동, 음성 안내, 화면 켜짐 유지

const VIBRATION = [300, 120, 300];
const CYCLE_MS = 1400;

let ctx = null;
let out = null;
let loop = null;
let speaking = false;
let wantAwake = false;
let wakeLock = null;

const vibrate = (p) => {
  try {
    navigator.vibrate?.(p);
  } catch {
    /* 아이폰 등 미지원 */
  }
};

/** 음 하나: 빠르게 올라가고 decay 동안 줄어듦 */
function tone(type, freq, t, dur, level, { attack = 0.008, hold = 0 } = {}) {
  const osc = ctx.createOscillator();
  const g = ctx.createGain();
  osc.type = type;
  osc.frequency.value = freq;
  g.gain.setValueAtTime(0.0001, t);
  g.gain.linearRampToValueAtTime(level, t + attack);
  if (hold) g.gain.setValueAtTime(level, t + attack + hold);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  osc.connect(g);
  g.connect(out);
  osc.start(t);
  osc.stop(t + dur + 0.02);
  return osc;
}

/**
 * 알람 소리 종류. play(level, t0)는 한 묶음(1.4초 안)을 예약함
 * level은 0~1, 소리마다 체감 크기가 달라서 gain으로 보정
 */
export const SOUNDS = {
  beep: {
    name: '알람시계',
    desc: '삐삐삐삐',
    play(level, t0) {
      for (let i = 0; i < 4; i++) tone('square', 2000, t0 + i * 0.16, 0.1, level * 0.5, { hold: 0.08 });
    },
  },
  bell: {
    name: '하차벨',
    desc: '띵동',
    play(level, t0) {
      const v = Math.min(1, level * 1.1);
      tone('triangle', 1319, t0, 0.6, v);
      tone('sine', 2638, t0, 0.3, v * 0.25);
      tone('triangle', 1047, t0 + 0.6, 0.75, v);
      tone('sine', 2094, t0 + 0.6, 0.35, v * 0.25);
    },
  },
  chime: {
    name: '차임',
    desc: '도미솔도',
    play(level, t0) {
      const v = Math.min(1, level * 1.1);
      [1047, 1319, 1568, 2093].forEach((f, i) => tone('sine', f, t0 + i * 0.17, 0.55, v));
    },
  },
  siren: {
    name: '사이렌',
    desc: '위잉위잉',
    play(level, t0) {
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(700, t0);
      osc.frequency.linearRampToValueAtTime(1500, t0 + 0.6);
      osc.frequency.linearRampToValueAtTime(700, t0 + 1.2);
      const v = level * 0.35;
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.linearRampToValueAtTime(v, t0 + 0.05);
      g.gain.setValueAtTime(v, t0 + 1.15);
      g.gain.linearRampToValueAtTime(0.0001, t0 + 1.25);
      osc.connect(g);
      g.connect(out);
      osc.start(t0);
      osc.stop(t0 + 1.3);
    },
  },
  silent: {
    name: '무음',
    desc: '진동과 화면만 (아이폰은 진동 없음)',
    silent: true,
    play() {},
  },
};

export const DEFAULT_SOUND = 'beep';
const soundOf = (id) => SOUNDS[id] ?? SOUNDS[DEFAULT_SOUND];

/**
 * 반드시 사용자 터치(알림 시작, 미리 듣기) 안에서 불러야 함
 * 브라우저 자동재생 제한 때문에 이때 열어둔 AudioContext로 나중에 알람을 울림
 */
export function unlock() {
  try {
    // 아이폰 사파리: 무음 스위치가 켜져 있어도 미디어처럼 소리 내기 (지원 브라우저만)
    if (navigator.audioSession) navigator.audioSession.type = 'playback';
  } catch {
    /* 무시 */
  }
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) return false;
  if (!ctx) {
    ctx = new AC();
    const comp = ctx.createDynamicsCompressor();
    out = ctx.createGain();
    out.connect(comp);
    comp.connect(ctx.destination);
  }
  if (ctx.state !== 'running') ctx.resume().catch(() => {});
  // 무음 버퍼를 한 번 재생해서 오디오 출력 깨우기 (iOS)
  const src = ctx.createBufferSource();
  src.buffer = ctx.createBuffer(1, 1, 22050);
  src.connect(ctx.destination);
  src.start(0);
  return true;
}

function playCycle(sound, level) {
  if (!ctx || sound.silent) return;
  if (ctx.state !== 'running') ctx.resume().catch(() => {});
  sound.play(level, ctx.currentTime + 0.03);
}

/**
 * 알람 시작
 * continuous: 졸음 모드. 끌 때까지 울리고 점점 커짐. 아니면 3번만
 * speech: 두 번 울린 뒤 한 번 읽어줄 문장 (무음이면 생략)
 */
export function start({ continuous = true, speech = null, sound = DEFAULT_SOUND } = {}) {
  stop();
  unlock();
  const s = soundOf(sound);
  let n = 0;
  const max = continuous ? Infinity : 3;
  const tick = () => {
    if (n >= max) {
      clearInterval(loop);
      loop = null;
      return;
    }
    const level = continuous ? Math.min(1, 0.4 + n * 0.08) : 0.9;
    if (!speaking) playCycle(s, level);
    vibrate(VIBRATION);
    n++;
  };
  tick();
  loop = setInterval(tick, CYCLE_MS);
  if (speech && !s.silent) setTimeout(() => loop && speak(speech), CYCLE_MS * 2 + 100);
}

export function stop() {
  if (loop) clearInterval(loop);
  loop = null;
  vibrate(0);
  try {
    window.speechSynthesis?.cancel();
  } catch {
    /* 무시 */
  }
  speaking = false;
}

export const isRinging = () => loop != null;

/** 미리 듣기: 한 묶음만 */
export function preview(sound = DEFAULT_SOUND) {
  const ok = unlock();
  playCycle(soundOf(sound), 0.8);
  vibrate(VIBRATION);
  return ok;
}

function speak(text) {
  const synth = window.speechSynthesis;
  if (!synth || typeof SpeechSynthesisUtterance === 'undefined') return;
  try {
    const u = new SpeechSynthesisUtterance(text);
    u.lang = 'ko-KR';
    speaking = true;
    const done = () => {
      speaking = false;
    };
    u.onend = done;
    u.onerror = done;
    setTimeout(done, 6000); // onend가 안 오는 브라우저 대비
    synth.speak(u);
  } catch {
    speaking = false;
  }
}

// 화면 켜짐 유지

async function acquireWakeLock() {
  if (!('wakeLock' in navigator) || wakeLock) return;
  try {
    wakeLock = await navigator.wakeLock.request('screen');
    wakeLock.addEventListener('release', () => {
      wakeLock = null;
    });
  } catch {
    /* 저전력 모드 등에서 거부될 수 있음 */
  }
}

export async function keepAwake(on) {
  wantAwake = on;
  if (on) await acquireWakeLock();
  else {
    try {
      await wakeLock?.release();
    } catch {
      /* 무시 */
    }
    wakeLock = null;
  }
}

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible') return;
  if (wantAwake) acquireWakeLock();
  if (ctx && ctx.state !== 'running') ctx.resume().catch(() => {});
});
