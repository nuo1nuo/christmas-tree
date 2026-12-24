export function getFullscreenElement() {
  const doc = globalThis.document;
  return doc?.fullscreenElement || doc?.webkitFullscreenElement || null;
}

export function isFullscreenSupported() {
  const doc = globalThis.document;
  const el = doc?.documentElement;
  if (!el) return false;
  if (doc.fullscreenEnabled === false && doc.webkitFullscreenEnabled !== true) return false;
  return typeof el.requestFullscreen === 'function' || typeof el.webkitRequestFullscreen === 'function';
}

export async function enterFullscreen() {
  if (getFullscreenElement()) return true;
  if (!isFullscreenSupported()) return false;
  const el = globalThis.document.documentElement;
  try {
    await (typeof el.requestFullscreen === 'function' ? el.requestFullscreen() : el.webkitRequestFullscreen());
    return true;
  } catch {
    return false;
  }
}

export async function exitFullscreen() {
  if (!getFullscreenElement()) return true;
  const doc = globalThis.document;
  try {
    const exit = doc.exitFullscreen || doc.webkitExitFullscreen;
    if (typeof exit !== 'function') return false;
    await exit.call(doc);
    return true;
  } catch {
    return false;
  }
}

/**
 * 手机端：开场/烟花播放期间，点一下画面隐藏或显示按钮，让画面更干净。
 * 非手机环境返回 undefined。
 */
export function setupPlaybackControls(mobile, hideToolbar = () => {}) {
  if (!mobile) return;
  let playing = false;
  let controlsHidden = false;
  const classes = document.body.classList;
  const sync = () => {
    classes.toggle('mobile-playback', playing);
    classes.toggle('playback-controls-hidden', controlsHidden);
  };

  const setPlaying = (nextPlaying) => {
    if (playing === nextPlaying) return;
    playing = nextPlaying;
    controlsHidden = playing;
    sync();
    hideToolbar();
  };

  const toggleControls = () => {
    if (!playing) return;
    controlsHidden = !controlsHidden;
    sync();
    if (controlsHidden) hideToolbar();
  };

  sync();
  return { setPlaying, toggleControls };
}

export function canvasPoint(canvas, clientX, clientY) {
  const rect = canvas.getBoundingClientRect();
  return [clientX - rect.left, clientY - rect.top];
}
