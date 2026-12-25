// Audio / vibration / voice cues and screen wake lock for the session timer.
// Browsers only allow sound after a tap, so call unlock() from the "Start" button.

export interface CuePrefs { beep: boolean; vibrate: boolean; voice: boolean }
const KEY = "fit.cues";

export function loadCuePrefs(): CuePrefs {
  try {
    return { beep: true, vibrate: true, voice: true, ...JSON.parse(localStorage.getItem(KEY) ?? "{}") };
  } catch {
    return { beep: true, vibrate: true, voice: true };
  }
}
export function saveCuePrefs(p: CuePrefs) {
  try {
    localStorage.setItem(KEY, JSON.stringify(p));
  } catch { /* ignore */ }
}

let ctx: AudioContext | null = null;

/**
 * Lets the user's music keep playing: "ambient" sound mixes with other apps instead of pausing them
 * (iOS 16.4+; other browsers already mix). iOS may still lower the music while the voice speaks.
 */
function mixWithMusic() {
  const session = (navigator as unknown as { audioSession?: { type: string } }).audioSession;
  if (session) session.type = "ambient";
}

export function unlock(p: CuePrefs) {
  try {
    mixWithMusic(); // must come before any sound
    if (p.beep) {
      ctx ??= new AudioContext();
      if (ctx.state !== "running") void ctx.resume();
    }
    // iOS: a silent utterance inside the tap enables later speech.
    if (p.voice && "speechSynthesis" in window) speechSynthesis.speak(new SpeechSynthesisUtterance(""));
  } catch { /* no audio */ }
}

export function beep(p: CuePrefs, kind: "tick" | "go" | "end" = "tick") {
  if (!p.beep || !ctx) return;
  try {
    if (ctx.state !== "running") void ctx.resume(); // e.g. after a phone call
    const o = ctx.createOscillator(), g = ctx.createGain();
    o.type = "sine";
    o.frequency.value = kind === "tick" ? 660 : kind === "go" ? 990 : 520;
    const len = kind === "tick" ? 0.12 : 0.35;
    g.gain.setValueAtTime(0.0001, ctx.currentTime);
    g.gain.exponentialRampToValueAtTime(0.4, ctx.currentTime + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + len);
    o.connect(g).connect(ctx.destination);
    o.start();
    o.stop(ctx.currentTime + len + 0.05);
  } catch { /* ignore */ }
}

export function vibrate(p: CuePrefs, pattern: number | number[]) {
  if (p.vibrate && "vibrate" in navigator) navigator.vibrate(pattern);
}

export function say(p: CuePrefs, text: string) {
  if (!p.voice || !("speechSynthesis" in window)) return;
  try {
    speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    u.rate = 1.05;
    speechSynthesis.speak(u);
  } catch { /* ignore */ }
}

/** Keeps the screen on while the session runs; re-acquired when the app comes back to the front. */
export function keepAwake(): () => void {
  let lock: WakeLockSentinel | null = null;
  let stopped = false;
  const acquire = async () => {
    try {
      if (!stopped && "wakeLock" in navigator && document.visibilityState === "visible") lock = await navigator.wakeLock.request("screen");
    } catch { /* not allowed (e.g. low battery) */ }
  };
  const onVis = () => void acquire();
  void acquire();
  document.addEventListener("visibilitychange", onVis);
  return () => {
    stopped = true;
    document.removeEventListener("visibilitychange", onVis);
    void lock?.release().catch(() => undefined);
  };
}
