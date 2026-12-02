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

/**
 * 반드시 사용자 터치(알림 시작, 소리 테스트) 안에서 불러야 함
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

/** 삐삐삐삐 한 묶음 */
function beepCycle(level) {
  if (!ctx) return;
  if (ctx.state !== 'running') ctx.resume().catch(() => {});
  const t0 = ctx.currentTime + 0.03;
  for (let i = 0; i < 4; i++) {
    const t = t0 + i * 0.16;
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = 'square';
    osc.frequency.value = 2000; // 폰 스피커에서 잘 들리는 높은 음
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(level, t + 0.008);
    g.gain.setValueAtTime(level, t + 0.09);
    g.gain.linearRampToValueAtTime(0, t + 0.1);
    osc.connect(g);
    g.connect(out);
    osc.start(t);
    osc.stop(t + 0.12);
  }
}

/**
 * 알람 시작
 * continuous: 졸음 모드. 끌 때까지 울리고 점점 커짐. 아니면 3번만
 * speech: 두 번 울린 뒤 한 번 읽어줄 문장
 */
export function start({ continuous = true, speech = null } = {}) {
  stop();
  unlock();
  let n = 0;
  const max = continuous ? Infinity : 3;
  const tick = () => {
    if (n >= max) {
      clearInterval(loop);
      loop = null;
      return;
    }
    const level = continuous ? Math.min(0.5, 0.2 + n * 0.04) : 0.45;
    if (!speaking) beepCycle(level);
    vibrate(VIBRATION);
    n++;
  };
  tick();
  loop = setInterval(tick, CYCLE_MS);
  if (speech) setTimeout(() => loop && speak(speech), CYCLE_MS * 2 + 100);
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

/** 소리 테스트: 한 묶음만 */
export function test() {
  const ok = unlock();
  beepCycle(0.4);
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
