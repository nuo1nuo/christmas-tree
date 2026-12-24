import { FilesetResolver, HandLandmarker } from '@mediapipe/tasks-vision';
import { mediaPipeAssetLoader } from './MediaPipeAssetLoader.js';
import { classifyHand, detectTilt, GESTURE } from './gestures.js';

// 手势判定移植自 Simple53/Christmas_Tree_Album：握拳 / 张开 / 食指 / 食指倾斜。
const GESTURE_STABLE_FRAMES = 2;   // 同一手势连续出现 N 次检测才触发，过滤过渡姿势
const TILT_COOLDOWN_MS = 3000;     // 倾斜切换照片的冷却时间（与 Simple53 一致）

const GESTURE_LABELS = {
  [GESTURE.FIST]: '握拳 · 圣诞树环绕',
  [GESTURE.OPEN]: '张开 · 照片圆环',
  [GESTURE.POINTING]: '食指 · 查看照片（倾斜切换）',
};

const HAND_CONNECTIONS = [
  [0, 1], [1, 2], [2, 3], [3, 4],
  [0, 5], [5, 6], [6, 7], [7, 8],
  [5, 9], [9, 10], [10, 11], [11, 12],
  [9, 13], [13, 14], [14, 15], [15, 16],
  [13, 17], [17, 18], [18, 19], [19, 20],
  [0, 17],
];

export class HandController {
  constructor(options = {}) {
    this.video = options.video;
    this.previewCanvas = options.previewCanvas;
    this.previewCtx = this.previewCanvas?.getContext('2d') || null;
    this.onStateChange = options.onStateChange || (() => {});
    this.onGestureLabel = options.onGestureLabel || (() => {});
    this.onGesture = options.onGesture || (() => {});   // (GESTURE.* | TILT.*) 稳定手势触发
    this.onFrame = options.onFrame || (() => {});

    this.handLandmarker = null;
    this.stream = null;
    this.enabled = false;
    this.loading = false;
    this.preloadScheduled = false;
    this.resolvedWasmFiles = null;
    this.rafId = 0;
    this.lastVideoTime = -1;
    this.lastDetectTs = 0;
    this.lastFrameTs = 0;

    // 手势稳定性与倾斜冷却
    this.candidateGesture = null;
    this.candidateCount = 0;
    this.stableGesture = null;
    this.lastTiltTs = -Infinity;   // 首次倾斜不受冷却影响
    this.hadSkeleton = false;
    this.lastLabelText = '';
    this.lastLabelDetected = null;

    this.previewVisible = true;
    this.handState = {
      detected: false,
      x: 0,
      y: 0,
      gesture: null,   // 当前帧的原始手势（GESTURE.* 或 null），用于决定移手是否旋转场景
    };

    this.mobile =
      window.matchMedia('(pointer: coarse)').matches ||
      Math.min(window.innerWidth, window.innerHeight) < 650;
    this.adaptiveInterval = this.mobile ? 70 : 40;
  }

  setPreviewVisible(visible) {
    this.previewVisible = Boolean(visible);
    if (!this.previewVisible && this.hadSkeleton && this.previewCanvas && this.previewCtx) {
      this.previewCtx.clearRect(0, 0, this.previewCanvas.width, this.previewCanvas.height);
      this.hadSkeleton = false;
    }
  }

  async toggle() {
    if (this.loading) return this.enabled;
    if (this.enabled) {
      this.stop();
      return false;
    }
    await this.start();
    return this.enabled;
  }

  async start() {
    if (this.enabled || this.loading) return;
    this.loading = true;
    this.onStateChange({ active: false, loading: true, message: '请求摄像头权限…' });

    try {
      if (!navigator.mediaDevices?.getUserMedia) {
        throw new Error('当前浏览器或非 HTTPS/Localhost 环境不支持摄像头调用');
      }

      this.stream = await navigator.mediaDevices.getUserMedia({
        video: {
          width: { ideal: 160, max: 200 },
          height: { ideal: 120, max: 160 },
          frameRate: { ideal: 12, max: 15 },
          facingMode: 'user',
        },
        audio: false,
      });

      this.video.srcObject = this.stream;
      await this.video.play();

      if (!this.handLandmarker) {
        this.onStateChange({ active: false, loading: true, progress: 2, message: '加载模型 0%…' });
        this.handLandmarker = await this._createLandmarker((pct) => {
          this.onStateChange({
            active: false,
            loading: true,
            progress: pct,
            message: pct >= 100 ? '初始化手势引擎…' : `加载模型 ${pct}%…`,
          });
        });
      }

      this.enabled = true;
      this.loading = false;
      this.lastVideoTime = -1;
      this.lastFrameTs = performance.now();
      this.onStateChange({ active: true, loading: false, progress: null, message: '摄像头已开启' });
      this._emitLabel('等待手势…', false);
      this._loop();
    } catch (err) {
      this.stop();
      this.loading = false;
      const msg = this._friendlyError(err);
      this.onStateChange({ active: false, loading: false, progress: null, error: msg });
    }
  }

  async _resolveWasmFilenames() {
    if (this.resolvedWasmFiles) return this.resolvedWasmFiles;
    try {
      const fileset = await FilesetResolver.forVisionTasks('');
      const loaderFile = (fileset?.wasmLoaderPath || '').replace(/^\/+/, '') || 'vision_wasm_internal.js';
      const wasmFile = (fileset?.wasmBinaryPath || '').replace(/^\/+/, '') || 'vision_wasm_internal.wasm';
      this.resolvedWasmFiles = { loaderFile, wasmFile };
    } catch {
      this.resolvedWasmFiles = {
        loaderFile: 'vision_wasm_internal.js',
        wasmFile: 'vision_wasm_internal.wasm',
      };
    }
    return this.resolvedWasmFiles;
  }

  schedulePreload() {
    if (this.preloadScheduled || this.handLandmarker || navigator.connection?.saveData) return;
    this.preloadScheduled = true;

    const run = async () => {
      if (this.handLandmarker) return;
      try {
        const { loaderFile, wasmFile } = await this._resolveWasmFilenames();
        await mediaPipeAssetLoader.loadBundle({ loaderFile, wasmFile });
      } catch {
        // 静默预加载失败时不干扰主画面与用户交互
      }
    };

    if (typeof requestIdleCallback === 'function') {
      requestIdleCallback(() => {
        run();
      }, { timeout: 2500 });
    } else {
      setTimeout(run, 1200);
    }
  }

  async _createLandmarker(onProgress) {
    const { loaderFile, wasmFile } = await this._resolveWasmFilenames();
    const { loaderBytes, wasmBytes, modelBytes } = await mediaPipeAssetLoader.loadBundle({
      loaderFile,
      wasmFile,
      onProgress,
    });

    const loaderUrl = URL.createObjectURL(new Blob([loaderBytes], { type: 'text/javascript' }));
    const wasmUrl = URL.createObjectURL(new Blob([wasmBytes], { type: 'application/wasm' }));
    const vision = {
      wasmLoaderPath: loaderUrl,
      wasmBinaryPath: wasmUrl,
    };

    const makeOpts = (delegate) => ({
      baseOptions: {
        modelAssetBuffer: modelBytes.slice(),
        delegate,
      },
      runningMode: 'VIDEO',
      numHands: 1,
      minHandDetectionConfidence: 0.55,
      minHandPresenceConfidence: 0.55,
      minTrackingConfidence: 0.55,
    });

    try {
      try {
        return await HandLandmarker.createFromOptions(vision, makeOpts('GPU'));
      } catch {
        return await HandLandmarker.createFromOptions(vision, makeOpts('CPU'));
      }
    } finally {
      URL.revokeObjectURL(loaderUrl);
      URL.revokeObjectURL(wasmUrl);
    }
  }

  _friendlyError(err) {
    const name = err?.name || '';
    if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
      return '未获得摄像头权限，请在浏览器地址栏允许访问后重试。';
    }
    if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
      return '未检测到可用摄像头设备，仍可直接使用鼠标/触控交互。';
    }
    if (name === 'NotReadableError') {
      return '摄像头正被其他程序占用，请关闭占用后重试。';
    }
    if (/没有进展|timeout|Failed to fetch|NetworkError|Load failed/i.test(err?.message || '')) {
      return '手势模型下载失败（约 19MB，网络较慢或中断）。下载成功一次后会缓存在浏览器里，请换个网络或稍后点击「手势」重试。';
    }
    return err?.message || '无法启动手势识别，请检查网络或浏览器权限。';
  }

  _emitLabel(text, detected) {
    if (text === this.lastLabelText && detected === this.lastLabelDetected) return;
    this.lastLabelText = text;
    this.lastLabelDetected = detected;
    this.onGestureLabel(text, detected);
  }

  _loop() {
    if (!this.enabled) return;
    this.rafId = requestAnimationFrame(() => this._loop());

    const now = performance.now();
    const wasDetected = this.handState.detected;
    const dt = this.lastFrameTs ? Math.min((now - this.lastFrameTs) / 1000, 0.08) : 0.016;
    this.lastFrameTs = now;

    if (
      this.video.readyState >= 2 &&
      this.handLandmarker &&
      this.video.currentTime !== this.lastVideoTime &&
      now - this.lastDetectTs >= this.adaptiveInterval
    ) {
      this.lastDetectTs = now;
      this.lastVideoTime = this.video.currentTime;
      try {
        const t0 = performance.now();
        const res = this.handLandmarker.detectForVideo(this.video, now);
        const inferMs = performance.now() - t0;
        const baseInterval = this.mobile ? 70 : 40;
        this.adaptiveInterval = Math.min(180, Math.max(baseInterval, inferMs * 2.2));

        const landmarks = res?.landmarks?.[0] || null;
        this._processLandmarks(landmarks, now);
        if (this.previewVisible) {
          this._drawSkeleton(landmarks);
        }
      } catch (e) {
        console.warn('Hand detection error:', e);
      }
    }

    if (this.handState.detected || wasDetected) {
      this.onFrame(this.handState, dt);
    }
  }

  _resetGestureState() {
    this.candidateGesture = null;
    this.candidateCount = 0;
    this.stableGesture = null;
  }

  _processLandmarks(lm, now) {
    if (!lm) {
      this.handState.detected = false;
      this.handState.gesture = null;
      this._resetGestureState();
      this._emitLabel('未检测到手掌', false);
      return;
    }

    // 视频为镜像预览，lm[9].x 翻转后更符合直觉：手向右移 -> x 为正
    const rawX = (0.5 - lm[9].x) * 2;
    const rawY = (lm[9].y - 0.5) * 2;
    if (!this.handState.detected) {
      this.handState.x = rawX;
      this.handState.y = rawY;
    } else {
      this.handState.x += (rawX - this.handState.x) * 0.82;
      this.handState.y += (rawY - this.handState.y) * 0.82;
    }
    this.handState.detected = true;

    const gesture = classifyHand(lm);
    this.handState.gesture = gesture;

    // 同一手势连续出现达到阈值后才算稳定；只在"稳定手势发生变化"时触发一次动作。
    if (gesture === this.candidateGesture) {
      this.candidateCount++;
    } else {
      this.candidateGesture = gesture;
      this.candidateCount = 1;
    }
    if (this.candidateCount >= GESTURE_STABLE_FRAMES && gesture !== this.stableGesture) {
      this.stableGesture = gesture;
      if (gesture) this.onGesture(gesture);
    }

    // 食指指向时，指尖相对指根左右偏移 -> 上一张 / 下一张
    let label = gesture ? GESTURE_LABELS[gesture] : '请比出：握拳 / 张开 / 食指';
    if (this.stableGesture === GESTURE.POINTING && gesture === GESTURE.POINTING) {
      const tilt = detectTilt(lm);
      if (tilt && now - this.lastTiltTs > TILT_COOLDOWN_MS) {
        this.lastTiltTs = now;
        this.onGesture(tilt);
        label = '倾斜 · 切换照片';
      }
    }
    this._emitLabel(label, true);
  }

  _drawSkeleton(lm) {
    const c = this.previewCanvas;
    const ctx = this.previewCtx;
    if (!c || !ctx) return;

    if (!lm) {
      if (this.hadSkeleton) {
        ctx.clearRect(0, 0, c.width, c.height);
        this.hadSkeleton = false;
      }
      return;
    }

    ctx.clearRect(0, 0, c.width, c.height);
    // 镜像映射手部关键点骨架（视频已通过 CSS scaleX(-1) 零拷贝展示）
    ctx.strokeStyle = 'rgba(249, 221, 160, 0.88)';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    for (const [a, b] of HAND_CONNECTIONS) {
      const ax = (1 - lm[a].x) * c.width;
      const ay = lm[a].y * c.height;
      const bx = (1 - lm[b].x) * c.width;
      const by = lm[b].y * c.height;
      ctx.moveTo(ax, ay);
      ctx.lineTo(bx, by);
    }
    ctx.stroke();

    for (let i = 0; i < lm.length; i++) {
      const x = (1 - lm[i].x) * c.width;
      const y = lm[i].y * c.height;
      ctx.fillStyle = i === 4 || i === 8 ? '#ff9ee2' : '#fff6dc';
      ctx.beginPath();
      ctx.arc(x, y, i === 4 || i === 8 ? 3 : 2, 0, Math.PI * 2);
      ctx.fill();
    }
    this.hadSkeleton = true;
  }

  stop() {
    this.enabled = false;
    cancelAnimationFrame(this.rafId);
    this.handState.detected = false;
    this.handState.gesture = null;
    this._resetGestureState();
    this.hadSkeleton = false;
    this.lastLabelText = '';
    this.lastLabelDetected = null;
    this.adaptiveInterval = this.mobile ? 70 : 40;

    if (this.stream) {
      for (const track of this.stream.getTracks()) {
        track.stop();
      }
      this.stream = null;
    }
    if (this.video) {
      this.video.srcObject = null;
    }
    if (this.previewCanvas && this.previewCtx) {
      this.previewCtx.clearRect(0, 0, this.previewCanvas.width, this.previewCanvas.height);
    }
    this.onFrame(this.handState, 0);
    this.onStateChange({ active: false, loading: false, message: '摄像头已关闭' });
  }

  dispose() {
    this.stop();
    this.handLandmarker?.close?.();
    this.handLandmarker = null;
  }
}
