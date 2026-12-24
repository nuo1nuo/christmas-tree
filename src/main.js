import './style.css';
import { Experience } from './scene/Experience.js';
import { HandController } from './interaction/HandController.js';
import { GESTURE, TILT } from './interaction/gestures.js';
import { Controls } from './ui/Controls.js';
import { setupMobileLandscape } from './ui/MobileLandscape.js';
import { SoundEngine } from './audio/SoundEngine.js';
import { unlockContent } from './security/unlock.js';

const canvas = document.getElementById('scene');
const errorOverlay = document.getElementById('webgl-error');
const errorTitle = document.getElementById('webgl-error-title');
const errorText = document.getElementById('webgl-error-text');

function showFatalError(msg) {
  errorText.textContent = msg;
  errorOverlay.classList.remove('hidden');
}

async function start() {
  const sound = new SoundEngine({ deferStart: true });
  const tryUnlockAudio = (e) => {
    if (e.target?.closest?.('#btn-sound, #btn-music-next')) return;
    sound.unlock({ fromGesture: true });
  };
  for (const evt of ['pointerdown', 'mousedown', 'touchstart', 'touchend', 'click', 'keydown']) {
    window.addEventListener(evt, tryUnlockAudio, { capture: true, passive: true });
  }
  const unlockInWeChat = () => sound.unlock({ fromGesture: true });
  if (typeof window.WeixinJSBridge?.invoke === 'function') {
    window.WeixinJSBridge.invoke('getNetworkType', {}, unlockInWeChat);
  } else {
    document.addEventListener('WeixinJSBridgeReady', unlockInWeChat, { once: true });
  }
  document.addEventListener('visibilitychange', () => sound.setPageHidden(document.hidden));

  // 先输入密码解锁：解密成功后才创建场景。点击"打开"本身就是一次用户手势，音乐可以直接起播。
  const content = await unlockContent({ url: './content.enc', root: document.getElementById('unlock') });

  let controls = null;
  let landscape;
  const syncPlayback = () => landscape?.setPlaying(
    !experience.introCompleted || Boolean(controls?.openingPlaying) || experience.photoFireworks.playing
  );

  const experience = new Experience(canvas, {
    onStatus: (info) => controls?.updateStatus(info),
    onError: (msg) => showFatalError(msg),
    onSpark: () => sound.playSpark((experience._ndc?.x || 0) * 0.65),
    onFireworkSound: (type, detail) => sound.playFireworkEvent(type, detail),
    onFirstFrame: () => {
      sound.markSceneReady();
      setTimeout(() => {
        if (sound.isPendingUnlock) controls?.showAutoplayHint();
      }, 180);
    },
    onIntroStart: () => {
      document.body.classList.add('intro-pending');
      controls?.cancelIntroPoetry();
      syncPlayback();
    },
    onIntroReveal: () => document.body.classList.remove('intro-pending'),
    onIntroComplete: () => {
      controls?.playIntroPoetry();
      syncPlayback();
      handController.schedulePreload();
    },
    onFocusChange: (photoId) => {
      controls?.syncModeUI();
      if (photoId) sound.playSfx('flip');
    },
    onReticleUpdate: (st) => controls?.updateReticle(st),
    onCanvasTap: () => landscape?.toggleControls(),
    onPhotoFireworksChange: (playing, failed) => {
      controls?.syncPhotoFireworksUI(playing, failed);
      syncPlayback();
    },
    playFireworksWithoutPhotos: (complete) => controls.playFireworksWithoutPhotos(complete),
  });

  // 手势控制（规则来自 Simple53/Christmas_Tree_Album）：
  //   握拳 -> 圣诞树环绕    张开 -> 照片圆环    食指 -> 查看最近的照片
  //   查看照片时食指左右倾斜 -> 上一张 / 下一张（倾斜判定在 HandController 内，带冷却）
  const setModeByGesture = (mode) => {
    if (experience.photoFireworks.playing) return;
    if (experience.mode === mode) return;
    experience.setMode(mode);
    controls?.syncModeUI();
    sound.playSfx(mode === 'SCATTER' ? 'explode' : 'gather');
  };

  const handController = new HandController({
    video: document.getElementById('webcam-video'),
    previewCanvas: document.getElementById('webcam-canvas'),
    onStateChange: (st) => controls?.handleCamState(st),
    onGestureLabel: (text, active) => controls?.handleGestureLabel(text, active),
    onGesture: (gesture) => {
      if (experience.photoFireworks.playing) return;
      switch (gesture) {
        case GESTURE.FIST:
          setModeByGesture('TREE');
          break;
        case GESTURE.OPEN:
          setModeByGesture('SCATTER');
          break;
        case GESTURE.POINTING:
          if (experience.mode !== 'FOCUS' && experience.focusClosestPhoto()) controls?.syncModeUI();
          break;
        case TILT.LEFT:
          experience.cycleFocusedPhoto(-1);
          break;
        case TILT.RIGHT:
          experience.cycleFocusedPhoto(1);
          break;
        default:
          break;
      }
    },
    onFrame: (handState, dt) => {
      experience.applyHandInput(handState, dt);
    },
  });

  if (import.meta.env?.DEV) window.__galaxy = { experience, handController };

  controls = new Controls({
    experience,
    handController,
    sharedTree: content,
    sound,
    onOpeningPlaybackChange: syncPlayback,
  });

  landscape = setupMobileLandscape(
    document.getElementById('btn-landscape'),
    document.getElementById('btn-toolbar-landscape'),
    experience.mobile,
    () => controls.setToolbarHidden(true)
  );
  syncPlayback();
  controls.updateStatus({
    count: experience.treeParticles.particleCount,
    mode: experience.mode,
    theme: experience.targetTheme.name,
  });
}

start().catch((err) => {
  console.error(err);
  showFatalError(err?.message || '初始化 WebGL 渲染环境失败，请检查浏览器硬件加速设置。');
});
