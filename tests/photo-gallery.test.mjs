import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import { Experience } from '../src/scene/Experience.js';
import { PhotoWall } from '../src/scene/PhotoWall.js';
import { sampleFireworkImage } from '../src/scene/PhotoFireworks.js';
import { HandController } from '../src/interaction/HandController.js';
import { classifyHand, detectTilt, GESTURE, TILT } from '../src/interaction/gestures.js';
import { TreeParticles } from '../src/scene/TreeParticles.js';
import { THEMES } from '../src/config/themes.js';

function gallery() {
  const wall = new PhotoWall(null);
  const camera = new THREE.PerspectiveCamera(47, 16 / 9, 0.1, 100);
  camera.position.set(0, 4.25, 23);
  camera.lookAt(0, 4.25, 0);
  camera.updateMatrixWorld();
  wall.addPhoto({ id: 'left', dataUrl: '' });
  wall.addPhoto({ id: 'right', dataUrl: '' });
  return { wall, camera };
}

const gradient = { addColorStop() {} };
const ctx = new Proxy({}, {
  get(target, key) {
    if (key in target) return target[key];
    return key.startsWith('create') ? () => gradient : () => {};
  },
});
globalThis.document = { createElement: () => ({ getContext: () => ctx }) };
globalThis.Image = class {};

test('a completed fireworks show scatters the scene while a cancelled or failed show keeps its mode', async (t) => {
  let finishPlain;
  const events = [];
  const experience = Object.assign(Object.create(Experience.prototype), {
    mode: 'TREE',
    scatterFactor: 0,
    targetTheme: THEMES.pinkGold,
    onPhotoFireworksChange(playing, failed) { events.push([playing, failed]); },
    playFireworksWithoutPhotos(complete) { finishPlain = complete; },
    onFocusChange() {}, onReticleUpdate() {}, _emitStatus() {},
  });
  experience._initScene();
  const show = experience.photoFireworks;
  t.after(() => {
    for (const resource of [
      show, experience.photoWall, experience.treeParticles, experience.ribbonMesh,
      experience.sparkBurst, ...experience.shootingStars,
    ]) resource.dispose();
  });

  show.start([]);
  show.update(0.1, true, 390, 844);
  finishPlain();
  assert.equal(experience.mode, 'SCATTER');

  experience.setMode('TREE');
  show.start([]);
  show.update(0.1, true, 390, 844);
  show.stop();
  finishPlain();
  assert.equal(experience.mode, 'TREE');

  show.decode = async (photo) => {
    if (photo === 'bad') throw new Error('Unreadable photo');
    return sampleFireworkImage(new Uint8ClampedArray([180, 120, 90, 255]), 1, 1);
  };
  show.start(['valid', 'bad']);
  await new Promise(resolve => setImmediate(resolve));
  show.update(5, true, 390, 844);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(experience.mode, 'SCATTER');
  assert.equal(experience.scatterFactor, 1);
  assert.deepEqual(events.at(-1), [false, false]);

  experience.setMode('TREE');
  show.start(['bad']);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(experience.mode, 'TREE');
  assert.deepEqual(events.at(-1), [false, true]);
});

test('the star masks photos behind its body and keeps photos in front selectable', () => {
  const { wall, camera } = gallery();
  const tree = new TreeParticles(Object.values(THEMES)[0]);
  camera.position.y = 5.1;
  camera.lookAt(0, 5.1, 0);
  camera.updateMatrixWorld();
  tree.update(0, 0, 360 / Math.tan(47 * Math.PI / 360), 1, 1);
  wall.anyOpacityVisible = true;
  wall.items.forEach((item, index) => {
    item.cardGroup.position.set(0, 5.1, index ? 2 : -2);
    item.cardGroup.scale.setScalar(1);
    item.cardGroup.visible = true;
    item.currentOpacity = 1;
  });
  const experience = Object.assign(Object.create(Experience.prototype), {
    photoWall: wall, treeParticles: tree, camera, canvas: { clientHeight: 720 },
    renderW: 1280, renderH: 720, starPointLimit: 224,
  });
  assert.equal(tree.starDepthPoints.material.colorWrite, false);
  assert.equal(tree.starDepthPoints.material.depthWrite, true);
  assert.equal(wall.items[0].photoMat.depthTest, true);
  assert.equal(experience.resolvePhotoAtNDC(0, 0), 'right');
  wall.items[1].cardGroup.visible = false;
  assert.equal(experience.resolvePhotoAtNDC(0, 0), null);
  assert.equal(experience.resolveHandPhotoAtNDC(0, 0), null);
  assert.equal(tree.starBodyDepthAtNDC(camera, 0.15, 0, 1280, 720, 224), Infinity);
  tree.update(0, 0, 360 / Math.tan(47 * Math.PI / 360), 1, 0.3);
  assert.equal(experience.resolvePhotoAtNDC(0, 0), 'left');
  tree.dispose();
  wall.dispose();
});

test('the card back shows the same photo mirrored horizontally', () => {
  const { wall } = gallery();
  const { photoMesh, back } = wall.items[0];
  assert.equal(back.material, photoMesh.material);
  const frontUv = photoMesh.geometry.getAttribute('uv');
  const backUv = back.geometry.getAttribute('uv');
  for (let i = 0; i < frontUv.count; i++) {
    assert.ok(Math.abs(frontUv.getX(i) + backUv.getX(i) - 1) < 1e-7);
    assert.equal(frontUv.getY(i), backUv.getY(i));
  }
  wall.dispose();
});

test('pinch selects only the photo highlighted by the reticle', () => {
  const selected = [];
  const experience = Object.assign(Object.create(Experience.prototype), {
    mode: 'SCATTER',
    hoveredPhotoId: 'left',
    _reticleVisible: true,
    _handAim: new THREE.Vector2(0.5, 0.5),
    focusPhoto: (id, fromPinch) => selected.push([id, fromPinch]),
    photoWall: { hasVisiblePhotos: () => true },
    resolveHandPhotoAtNDC: () => 'right',
    triggerSparkAtNDC: () => {},
  });
  experience.grabNearestPhoto(0.25, 0, true);
  experience.hoveredPhotoId = null;
  experience.grabNearestPhoto(0.25, 0, true);
  experience.hoveredPhotoId = 'right';
  experience._reticleVisible = false;
  experience.grabNearestPhoto(0.25, 0, true);
  assert.deepEqual(selected, [['left', true]]);
});

test('gesture aim accepts the nearby rim but never pulls in a distant photo', () => {
  const { wall, camera } = gallery();
  wall.anyOpacityVisible = true;
  wall.items.forEach((item, index) => {
    item.cardGroup.position.set(index ? 2 : -2, 4.25, 0);
    item.cardGroup.scale.setScalar(1);
    item.cardGroup.visible = true;
    item.currentOpacity = 1;
  });
  const experience = Object.assign(Object.create(Experience.prototype), {
    photoWall: wall, camera, canvas: { clientHeight: 720 },
    treeParticles: { starBodyDepthAtNDC: () => Infinity },
  });
  assert.equal(experience.resolvePhotoAtNDC(0.155, 0, 4), null);
  assert.equal(experience.resolveHandPhotoAtNDC(0.155, 0), 'right');
  assert.equal(experience.resolveHandPhotoAtNDC(0.20, 0), null);
  wall.items[1].cardGroup.visible = false;
  assert.equal(experience.resolveHandPhotoAtNDC(0.155, 0), null);
  wall.dispose();
});

test('gesture input never shows an aiming reticle or hover state', () => {
  let displayed;
  const experience = Object.assign(Object.create(Experience.prototype), {
    mode: 'SCATTER',
    hoveredPhotoId: 'stale',
    _reticleVisible: true,
    _handSmoothX: null,
    _handMovingX: false,
    targetYaw: 0,
    onReticleUpdate: (reticle) => { displayed = reticle; },
  });
  experience.applyHandInput({ detected: true, gesture: 'OPEN', x: 0, y: 0 }, 1 / 60);
  assert.equal(displayed.visible, false);
  assert.equal(experience.hoveredPhotoId, null);
  assert.equal(experience._reticleVisible, false);
});

test('a quick release lets the flip finish, and a long hold releases immediately', () => {
  let exited = 0;
  let flipRemaining = 0.75;
  const experience = Object.assign(Object.create(Experience.prototype), {
    mode: 'FOCUS',
    focusedPhotoId: 'left',
    photoFocusFromPinch: true,
    photoReleaseAt: Infinity,
    elapsed: 3,
    photoWall: { focusFlipRemaining: () => flipRemaining },
    exitFocus: () => exited++,
  });
  experience.releasePinchedPhoto();
  assert.equal(exited, 0);
  assert.ok(experience.photoReleaseAt > 3.75);
  experience.photoFocusFromPinch = true;
  flipRemaining = 0;
  experience.releasePinchedPhoto();
  assert.equal(exited, 1);
});
test('the visible foreground card owns overlaps and empty space does not snap to one', () => {
  const { wall, camera } = gallery();
  for (let i = 0; i < wall.items.length; i++) {
    const item = wall.items[i];
    item.cardGroup.position.set(0, 4.25, i * 2);
    item.cardGroup.scale.setScalar(1);
    item.cardGroup.visible = true;
    item.currentOpacity = 1;
  }
  wall.anyOpacityVisible = true;
  assert.equal(wall.pickAtScreenPoint(camera, 0, 0, 720, 5), 'right');
  assert.equal(wall.pickAtScreenPoint(camera, 0.09, 0, 720, 5), null);
  wall.items[1].cardGroup.visible = false;
  assert.equal(wall.pickAtScreenPoint(camera, 0, 0, 720), 'left');
  wall.dispose();
});

test('the selected card completes two turns and settles face-forward', () => {
  const { wall, camera } = gallery();
  const angles = [];
  for (let i = 0; i < 90; i++) {
    wall.update(1 / 60, 4 + i / 60, camera, 'FOCUS', 'left', 1, 1);
    angles.push(wall.items[0].coin.rotation.y);
  }
  assert.ok(angles.some((angle) => Math.cos(angle) < -0.99));
  assert.ok(Math.max(...angles) >= 3.9 * Math.PI);
  assert.ok(Math.abs(Math.cos(angles.at(-1)) - 1) < 1e-8);
  assert.equal(wall.items[1].coin.rotation.y, 0);
  wall.dispose();
});

test('a frame edge has a small tolerance but two nearby edges never snap', () => {
  const { wall, camera } = gallery();
  wall.anyOpacityVisible = true;
  wall.items.forEach((item, index) => {
    item.cardGroup.position.set(index ? 0.66 : -0.66, 4.25, 0);
    item.cardGroup.scale.setScalar(1);
    item.cardGroup.visible = true;
    item.currentOpacity = 1;
  });
  assert.equal(wall.pickAtScreenPoint(camera, 0, 0, 720, 5), null);
  wall.items[1].cardGroup.visible = false;
  assert.equal(wall.pickAtScreenPoint(camera, 0, 0, 720), null);
  assert.equal(wall.pickAtScreenPoint(camera, 0, 0, 720, 5), 'left');
  wall.dispose();
});

test('portrait gallery fits the orbit and separates visible photo centers', () => {
  const { wall, camera } = gallery();
  camera.aspect = 390 / 844;
  camera.updateProjectionMatrix();
  for (let i = 0; i < 10; i++) wall.addPhoto({ id: 'photo-' + i, dataUrl: '' });
  for (let i = 0; i < 80; i++) wall.update(1 / 60, 5 + i / 60, camera, 'SCATTER', null, 1, 1);
  for (const item of wall.items) {
    const point = item.cardGroup.position.clone().project(camera);
    assert.ok(Math.abs(point.x) < 1 && Math.abs(point.y) < 1);
    assert.equal(wall.pickAtScreenPoint(camera, point.x, point.y, 844, 5), item.id);
  }
  wall.dispose();
});

// ---- 手势控制：移植自 Simple53/Christmas_Tree_Album（握拳 / 张开 / 食指 / 倾斜） ----
function handLandmarks({ index = 0.42, middle = 0.42, ring = 0.42, pinky = 0.40, tiltX = 0 } = {}) {
  const lm = Array.from({ length: 21 }, () => ({ x: 0.5, y: 0.8 }));
  lm[0] = { x: 0.5, y: 0.85 };
  const finger = (tip, mcp, dx, d) => {
    lm[mcp] = { x: 0.5 + dx, y: 0.67 };
    lm[tip] = { x: 0.5 + dx + (tip === 8 ? tiltX : 0), y: 0.85 - Math.sqrt(Math.max(d * d - dx * dx, 0)) };
  };
  finger(8, 5, -0.06, index);
  finger(12, 9, -0.02, middle);
  finger(16, 13, 0.02, ring);
  finger(20, 17, 0.06, pinky);
  return lm;
}
const OPEN = () => handLandmarks();
const FIST = () => handLandmarks({ index: 0.15, middle: 0.15, ring: 0.15, pinky: 0.14 });
const POINT = (extra = {}) => handLandmarks({ index: 0.42, middle: 0.15, ring: 0.15, pinky: 0.14, ...extra });

test('hand poses classify as open palm, fist or pointing, and ambiguous poses do nothing', () => {
  assert.equal(classifyHand(OPEN()), GESTURE.OPEN);
  assert.equal(classifyHand(FIST()), GESTURE.FIST);
  assert.equal(classifyHand(POINT()), GESTURE.POINTING);
  assert.equal(classifyHand(handLandmarks({ index: 0.30, middle: 0.30, ring: 0.30, pinky: 0.30 })), null);
  assert.equal(classifyHand(handLandmarks({ index: 0.42, middle: 0.42, ring: 0.15, pinky: 0.14 })), null);
  assert.equal(classifyHand(handLandmarks({ pinky: 0.15 })), null);
});

test('pointing tilt reports left or right only beyond the offset threshold', () => {
  assert.equal(detectTilt(POINT({ tiltX: -0.12 })), TILT.LEFT);
  assert.equal(detectTilt(POINT({ tiltX: 0.12 })), TILT.RIGHT);
  assert.equal(detectTilt(POINT({ tiltX: 0.03 })), null);
});

test('a gesture fires once after it is stable and again only when it changes', () => {
  globalThis.window = { matchMedia: () => ({ matches: false }), innerWidth: 1280, innerHeight: 720 };
  const fired = [];
  const hand = new HandController({ onGesture: (g) => fired.push(g) });
  let t = 1000;
  const feed = (lm, n = 1) => { for (let i = 0; i < n; i++) hand._processLandmarks(lm, (t += 60)); };

  feed(OPEN(), 1);
  assert.deepEqual(fired, [], 'a single frame is not stable yet');
  feed(OPEN(), 5);
  assert.deepEqual(fired, [GESTURE.OPEN], 'fires once while the pose is held');
  feed(FIST(), 3);
  assert.deepEqual(fired, [GESTURE.OPEN, GESTURE.FIST]);
  feed(handLandmarks({ index: 0.30, middle: 0.30, ring: 0.30, pinky: 0.30 }), 4);
  feed(FIST(), 3);
  assert.deepEqual(fired, [GESTURE.OPEN, GESTURE.FIST, GESTURE.FIST], 'passing through an unknown pose re-arms the gesture');
  hand._processLandmarks(null, (t += 60));
  assert.equal(hand.handState.detected, false);
  assert.equal(hand.handState.gesture, null);
});

test('pointing tilt switches photos, with a three second cooldown', () => {
  globalThis.window = { matchMedia: () => ({ matches: false }), innerWidth: 1280, innerHeight: 720 };
  const fired = [];
  const hand = new HandController({ onGesture: (g) => fired.push(g) });
  hand._processLandmarks(POINT(), 1000);
  hand._processLandmarks(POINT(), 1060);
  assert.deepEqual(fired, [GESTURE.POINTING]);

  hand._processLandmarks(POINT({ tiltX: 0.12 }), 1200);
  assert.deepEqual(fired, [GESTURE.POINTING, TILT.RIGHT]);
  hand._processLandmarks(POINT({ tiltX: 0.12 }), 2500);
  assert.equal(fired.length, 2, 'still cooling down');
  hand._processLandmarks(POINT({ tiltX: -0.12 }), 4300);
  assert.deepEqual(fired, [GESTURE.POINTING, TILT.RIGHT, TILT.LEFT]);
});

test('moving the hand rotates the scene only for fist in tree mode and open palm in ring mode', () => {
  const make = (mode) => Object.assign(Object.create(Experience.prototype), {
    mode,
    hoveredPhotoId: null,
    _reticleVisible: false,
    _handSmoothX: null,
    _handMovingX: false,
    _handRotating: false,
    targetYaw: 0,
    onReticleUpdate: () => {},
  });
  const sweep = (experience, gesture) => {
    for (let k = 0; k < 8; k++) {
      experience.applyHandInput({ detected: true, gesture, x: 0.06 * k, y: 0 }, 1 / 30);
    }
    return experience.targetYaw;
  };

  assert.notEqual(sweep(make('TREE'), 'FIST'), 0, 'fist rotates the tree');
  assert.equal(sweep(make('TREE'), 'OPEN'), 0, 'open palm does not rotate in tree mode');
  assert.notEqual(sweep(make('SCATTER'), 'OPEN'), 0, 'open palm rotates the ring');
  assert.equal(sweep(make('SCATTER'), 'FIST'), 0, 'fist does not rotate in ring mode');
  assert.equal(sweep(make('FOCUS'), 'POINTING'), 0, 'viewing a photo does not rotate');

  const idle = make('TREE');
  idle.applyHandInput({ detected: false }, 1 / 30);
  assert.equal(idle._handRotating, false, 'no hand keeps auto rotation running');
});

test('pointing focuses the closest photo and tilt cycles neighbours with wrap-around', () => {
  const experience = Object.assign(Object.create(Experience.prototype), {
    mode: 'SCATTER',
    modeBeforeFocus: 'SCATTER',
    focusedPhotoId: null,
    camera: { position: new THREE.Vector3(0, 4, 20) },
    photoFireworks: { stop() {} },
    onReticleUpdate: () => {},
    onFocusChange: () => {},
    _emitStatus: () => {},
  });
  const wall = new PhotoWall(null);
  for (const id of ['a', 'b', 'c']) wall.addPhoto({ id, dataUrl: '' });
  const near = { b: 4, a: 12, c: 18 };
  for (const item of wall.items) {
    item.currentOpacity = 1;
    item.cardGroup.visible = true;
    item.cardGroup.position.set(0, 4, 20 - near[item.id]);
    item.cardGroup.updateMatrixWorld(true);
  }
  wall.visible = true;
  wall.anyOpacityVisible = true;
  experience.photoWall = wall;

  assert.equal(experience.focusClosestPhoto(), true);
  assert.equal(experience.mode, 'FOCUS');
  assert.equal(experience.focusedPhotoId, 'b', 'closest = smallest distance to camera');
  experience.cycleFocusedPhoto(1);
  assert.equal(experience.focusedPhotoId, 'c', 'next follows photo order');
  experience.cycleFocusedPhoto(1);
  assert.equal(experience.focusedPhotoId, 'a', 'next wraps to the first photo');
  experience.cycleFocusedPhoto(-1);
  assert.equal(experience.focusedPhotoId, 'c', 'previous wraps back');

  experience.mode = 'TREE';
  assert.equal(experience.cycleFocusedPhoto(1), false, 'tilt only works while a photo is focused');
});

test('samples are replaced by real photos and excluded from real photo queries', () => {
  const wall = new PhotoWall(null);
  wall.addPhoto({ id: 'sample-0', dataUrl: '', isSample: true });
  wall.addPhoto({ id: 'sample-1', dataUrl: '', isSample: true });
  assert.equal(wall.realItems().length, 0);
  wall.removeSamples();
  assert.equal(wall.items.length, 0);
  wall.addPhoto({ id: 'mine', dataUrl: '' });
  assert.deepEqual(wall.realItems().map((it) => it.id), ['mine']);
});

test('ring copies are excluded from real photo queries so fireworks and counts use each photo once', () => {
  const wall = new PhotoWall(null);
  wall.addPhoto({ id: 'mine', dataUrl: '' });
  wall.addPhoto({ id: 'mine-ring-0', dataUrl: '', isReplica: true });
  wall.addPhoto({ id: 'mine-ring-1', dataUrl: '', isReplica: true });
  assert.equal(wall.items.length, 3);
  assert.deepEqual(wall.realItems().map((it) => it.id), ['mine']);
});


// ---- 画框：照片按原始比例完整显示，不再裁成圆形 ----
test('photos keep their own aspect ratio inside a rectangular frame instead of a cropped circle', () => {
  const { wall } = gallery();
  const item = wall.items[0];
  wall._applyAspect(item, 9 / 16);
  const params = item.photoMesh.geometry.parameters;
  assert.equal(item.photoMesh.geometry.type, 'PlaneGeometry');
  assert.ok(Math.abs(params.width / params.height - 9 / 16) < 1e-9, 'photo plane has the photo ratio');
  assert.ok(item.cardH > item.cardW, 'a portrait photo gets a portrait frame');
  assert.ok(item.cardW > params.width && item.cardH > params.height, 'the frame is larger than the photo');

  wall._applyAspect(item, 4 / 3);
  assert.ok(item.cardW > item.cardH, 'a landscape photo gets a landscape frame');
  const landscape = item.photoMesh.geometry.parameters;
  assert.ok(Math.abs(landscape.width / landscape.height - 4 / 3) < 1e-9);
  assert.equal(item.frameMesh.geometry.type, 'ShapeGeometry');
  assert.equal(item.frameMat.map, wall.sharedFrameTex, 'frame uses the shared gold texture');
  wall.dispose();
});

test('the whole rectangular card is hit, including corners a circle would miss', () => {
  const { wall, camera } = gallery();
  wall.anyOpacityVisible = true;
  const item = wall.items[0];
  wall.removePhoto('right');
  item.cardGroup.position.set(0, 4.25, 0);
  item.cardGroup.scale.setScalar(1);
  item.cardGroup.visible = true;
  item.currentOpacity = 1;
  // 世界坐标 (0.55, +0.55) 在照片区域的角上：距中心 0.78，超出旧的圆形半径 0.46
  const ndcX = 0.55 / (23 * Math.tan(23.5 * Math.PI / 180) * (16 / 9));
  const ndcY = 0.55 / (23 * Math.tan(23.5 * Math.PI / 180));
  assert.equal(wall.pickAtScreenPoint(camera, ndcX, ndcY, 720), 'left');
  assert.equal(wall.pickAtScreenPoint(camera, 0.1, 0, 720), null, 'well outside the frame is a miss');
  wall.dispose();
});

test('a focused photo is shown in full: the whole frame fits the screen with room to spare', () => {
  for (const aspect of [9 / 16, 3 / 4, 1, 4 / 3]) {
    const { wall, camera } = gallery();
    wall._applyAspect(wall.items[0], aspect);
    for (let i = 0; i < 240; i++) wall.update(1 / 60, 4 + i / 60, camera, 'FOCUS', 'left', 1, 1);
    const item = wall.items[0];
    const dist = item.cardGroup.position.distanceTo(camera.position);
    const halfH = dist * Math.tan(camera.fov * Math.PI / 360);
    const halfW = halfH * camera.aspect;
    assert.ok(Math.abs(item.cardGroup.scale.x - 1) < 1e-3, 'focused card is shown at full scale');
    assert.ok(item.cardH / 2 / halfH <= 0.79, `aspect ${aspect}: frame height fits`);
    assert.ok(item.cardW / 2 / halfW <= 0.81, `aspect ${aspect}: frame width fits`);
    assert.ok(Math.max(item.cardH / 2 / halfH, item.cardW / 2 / halfW) > 0.55, `aspect ${aspect}: and is shown large`);
    wall.dispose();
  }
});

test('thumbnails keep the full photo, and focusing swaps in a high resolution texture that is released afterwards', async () => {
  const savedImage = globalThis.Image;
  const savedDocument = globalThis.document;
  const canvases = [];
  globalThis.document = {
    createElement: () => {
      const canvas = { width: 0, height: 0, getContext: () => ctx };
      canvases.push(canvas);
      return canvas;
    },
  };
  globalThis.Image = class {
    set src(value) {
      this._src = value;
      if (!value) {   // 真实浏览器里清空 src 会触发 error 事件
        queueMicrotask(() => this.onerror?.());
        return;
      }
      this.naturalWidth = 4000;   // 4000 x 3000 的原图
      this.naturalHeight = 3000;
      queueMicrotask(() => this.onload?.());
    }
    get src() { return this._src; }
  };
  try {
    const wall = new PhotoWall(null);
    const camera = new THREE.PerspectiveCamera(47, 16 / 9, 0.1, 100);
    camera.position.set(0, 4.25, 23);
    camera.lookAt(0, 4.25, 0);
    camera.updateMatrixWorld();
    wall.addPhoto({ id: 'left', dataUrl: 'blob:test-photo' });
    await Promise.resolve();
    await Promise.resolve();
    const item = wall.items[0];
    assert.ok(Math.abs(item.aspect - 4 / 3) < 1e-9, 'frame follows the real photo ratio');
    assert.equal(item.tex.image.width, 1024, 'thumbnail is capped for the tree and ring');
    assert.equal(item.tex.image.height, 768, 'thumbnail keeps the full photo (no square crop)');
    assert.equal(item.photoMat.map, item.tex);

    wall.update(1 / 60, 10, camera, 'FOCUS', 'left', 1, 1);
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(item.hiState, 'ready');
    assert.equal(item.photoMat.map, item.hiTex, 'front and back now show the sharp texture');
    assert.equal(item.hiTex.image.width, 2560);
    assert.equal(item.hiTex.image.height, 1920);
    const sharp = item.hiTex;
    for (let i = 0; i < 20; i++) {   // 聚焦期间不能反复重新加载
      wall.update(1 / 60, 10.1 + i / 60, camera, 'FOCUS', 'left', 1, 1);
      await Promise.resolve();
    }
    assert.equal(item.hiState, 'ready');
    assert.equal(item.hiTex, sharp, 'the high resolution texture is created once while focused');

    wall.update(1 / 60, 11, camera, 'SCATTER', null, 1, 1);
    assert.equal(item.hiState, 'ready', 'kept briefly so quick photo changes do not flicker');
    wall.update(1 / 60, 14, camera, 'SCATTER', null, 1, 1);
    assert.equal(item.hiState, 'none');
    assert.equal(item.hiTex, null);
    assert.equal(item.photoMat.map, item.tex, 'falls back to the thumbnail to free GPU memory');
    wall.dispose();
  } finally {
    globalThis.Image = savedImage;
    globalThis.document = savedDocument;
  }
});
