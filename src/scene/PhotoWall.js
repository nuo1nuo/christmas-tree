import * as THREE from 'three';
import { helixPoint } from './TreeParticles.js';

const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const smoothstep = (a, b, x) => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};

const GOLDEN_ANGLE = 2.399963229728653;
const TURN = Math.PI * 2;
const FLIP_SECONDS = 1.20;

// 画框：照片保持原始比例完整显示，外面是米白衬纸 + 深色细线 + 金色画框
const PHOTO_BOX = 1.0;        // 照片区域最长边（卡片单位）
const MAT_W = 0.024;          // 米白色衬纸宽度
const LIP_W = 0.012;          // 画框内沿的深色细线宽度
const FRAME_W = 0.075;        // 金色画框宽度
const THUMB_MAX = 1024;       // 树上 / 圆环状态使用的缩略纹理最长边
const HI_MAX = 2560;          // 聚焦查看时加载的高清纹理最长边（来自未压缩原图）
const HI_RELEASE_SECONDS = 2.5;   // 离开聚焦这么久之后释放高清纹理，控制显存

/** 矩形环（外框减去内框），UV 按外框铺满，用来贴金属渐变。 */
function rectRing(wIn, hIn, wOut, hOut) {
  const shape = new THREE.Shape();
  shape.moveTo(-wOut / 2, -hOut / 2);
  shape.lineTo(wOut / 2, -hOut / 2);
  shape.lineTo(wOut / 2, hOut / 2);
  shape.lineTo(-wOut / 2, hOut / 2);
  shape.closePath();
  const hole = new THREE.Path();
  hole.moveTo(-wIn / 2, -hIn / 2);
  hole.lineTo(-wIn / 2, hIn / 2);
  hole.lineTo(wIn / 2, hIn / 2);
  hole.lineTo(wIn / 2, -hIn / 2);
  hole.closePath();
  shape.holes.push(hole);
  const geom = new THREE.ShapeGeometry(shape);
  const pos = geom.getAttribute('position');
  const uv = geom.getAttribute('uv');
  for (let i = 0; i < pos.count; i++) {
    uv.setXY(i, (pos.getX(i) + wOut / 2) / wOut, (pos.getY(i) + hOut / 2) / hOut);
  }
  return geom;
}

function drawScaled(source, maxSide) {
  const w = source.naturalWidth || source.width;
  const h = source.naturalHeight || source.height;
  const scale = Math.min(1, maxSide / Math.max(w, h));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(w * scale));
  canvas.height = Math.max(1, Math.round(h * scale));
  const ctx = canvas.getContext('2d', { colorSpace: 'srgb' }) || canvas.getContext('2d');
  if (ctx) {
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
  }
  return canvas;
}

// 树形态下照片环绕圣诞树旋转（手势项目：握拳 = 圣诞树环绕）
const TREE_PHOTO_SCALE = 0.98;   // 环绕树身时的照片缩放（星云圆环态为 1.15）
const GALLERY_SCALE = 1.15;
const TREE_BACK_OPACITY = 0.22;  // 绕到树背面时的最低不透明度，避免遮住树又不至于完全消失

/**
 * 3D 照片挂件墙：
 * - 运行在独立的 post-composite photoScene 中，材质 toneMapped = false，
 *   不受粒子 Bloom 泛光与色调映射影响，色彩真实通透。
 * - 当无可见照片时完全跳过渲染，零性能损耗。
 */
export class PhotoWall {
  constructor(renderer) {
    this.renderer = renderer;
    this.group = new THREE.Group();
    this.items = [];
    this.visible = true;
    this.anyOpacityVisible = false;
    this.themeAccent = new THREE.Color('#f9dda0');

    this._camDir = new THREE.Vector3();
    this._targetPos = new THREE.Vector3();
    this._lookDummy = new THREE.Object3D();
    this._projVec = new THREE.Vector3();
    this._worldPos = new THREE.Vector3();
    this._camRight = new THREE.Vector3();
    this._camUp = new THREE.Vector3();
    this._raycaster = new THREE.Raycaster();
    this._pointer = new THREE.Vector2();
    this._localRay = new THREE.Ray();
    this._inverse = new THREE.Matrix4();

    this.sharedFrameTex = this._createFrameTexture();
    this.anisotropy = Math.min(8, this.renderer?.capabilities?.getMaxAnisotropy?.() || 4);
    this._sortList = [];
    this._layoutList = [];
  }

  /** 真正的照片（不含内置示例，也不含为了环绕而复制的副本）。 */
  realItems() {
    return this.items.filter((it) => !it.isSample && !it.isReplica);
  }

  removeSamples() {
    for (const it of this.items.filter((p) => p.isSample)) this.removePhoto(it.id);
  }

  /** 离相机最近的可见照片（食指手势：查看最近的一张）。 */
  pickClosestToCamera(camera) {
    let best = null;
    let bestDist = Infinity;
    let fallback = null;
    let fallbackDist = Infinity;
    for (const item of this.items) {
      item.cardGroup.getWorldPosition(this._worldPos);
      const d = this._worldPos.distanceTo(camera.position);
      if (d < fallbackDist) { fallbackDist = d; fallback = item.id; }
      if (item.currentOpacity > 0.3 && d < bestDist) { bestDist = d; best = item.id; }
    }
    return best || fallback;
  }

  /** 按照片顺序取上一张 / 下一张（dir = -1 / +1）。 */
  neighborId(id, dir) {
    const n = this.items.length;
    if (!n) return null;
    const idx = this.items.findIndex((it) => it.id === id);
    if (idx === -1) return this.items[0].id;
    return this.items[(idx + dir + n) % n].id;
  }

  hasVisiblePhotos() {
    return this.visible && this.items.length > 0;
  }

  shouldRender() {
    return this.hasVisiblePhotos() && this.anyOpacityVisible;
  }

  setVisible(val) {
    this.visible = Boolean(val);
    if (!this.visible) {
      this.anyOpacityVisible = false;
      this.group.visible = false;
    }
  }

  setThemeAccent(hexColor) {
    this.themeAccent.set(hexColor);
    const ringTint = new THREE.Color('#ffffff').lerp(this.themeAccent, 0.15);
    for (const item of this.items) {
      item.frameMat.color.copy(ringTint);
    }
  }

  /** 金属画框贴图：对角渐变 + 一道柔和高光；UV 铺满整个外框，所以只有边框部分可见。 */
  _createFrameTexture() {
    const size = 256;
    const c = document.createElement('canvas');
    c.width = size;
    c.height = size;
    const ctx = c.getContext('2d', { colorSpace: 'srgb' }) || c.getContext('2d');

    const gold = ctx.createLinearGradient(0, 0, size, size);
    gold.addColorStop(0, '#f8dfaf');
    gold.addColorStop(0.24, '#d9a85b');
    gold.addColorStop(0.5, '#9a6c33');
    gold.addColorStop(0.76, '#ebc587');
    gold.addColorStop(1, '#a27035');
    ctx.fillStyle = gold;
    ctx.fillRect(0, 0, size, size);

    const sheen = ctx.createLinearGradient(0, size, size, 0);
    sheen.addColorStop(0, 'rgba(255, 244, 220, 0)');
    sheen.addColorStop(0.5, 'rgba(255, 244, 220, 0.34)');
    sheen.addColorStop(1, 'rgba(255, 244, 220, 0)');
    ctx.fillStyle = sheen;
    ctx.fillRect(0, 0, size, size);

    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.generateMipmaps = true;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.anisotropy = Math.min(8, this.renderer?.capabilities?.getMaxAnisotropy?.() || 4);
    return tex;
  }

  _newPhotoTexture() {
    const tex = new THREE.Texture();
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.generateMipmaps = true;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.anisotropy = this.anisotropy;
    return tex;
  }

  /** 按照片宽高比重建这张卡片的几何（照片、衬纸、细线、画框、背面）。 */
  _applyAspect(item, aspect) {
    item.aspect = aspect;
    const pw = aspect >= 1 ? PHOTO_BOX : PHOTO_BOX * aspect;
    const ph = aspect >= 1 ? PHOTO_BOX / aspect : PHOTO_BOX;
    const mw = pw + 2 * MAT_W;
    const mh = ph + 2 * MAT_W;
    const lw = mw + 2 * LIP_W;
    const lh = mh + 2 * LIP_W;
    const ow = lw + 2 * FRAME_W;
    const oh = lh + 2 * FRAME_W;
    item.cardW = ow;
    item.cardH = oh;
    // 用于排布间距的近似半径：介于半对角线和半长边之间
    item.radius = 0.5 * Math.hypot(ow, oh) * 0.78;

    for (const geom of item.geoms) geom.dispose();
    const photoGeom = new THREE.PlaneGeometry(pw, ph);
    const backGeom = photoGeom.clone();
    const backUv = backGeom.getAttribute('uv');
    for (let i = 0; i < backUv.count; i++) backUv.setX(i, 1 - backUv.getX(i));
    item.geoms = [
      photoGeom,
      backGeom,
      rectRing(pw, ph, mw, mh),
      rectRing(mw, mh, lw, lh),
      rectRing(lw, lh, ow, oh),
    ];
    // 画框贴图要铺满整个外框，所以画框环的 UV 取自外框而不是它自身的内外环
    const frameGeom = item.geoms[4];
    const fpos = frameGeom.getAttribute('position');
    const fuv = frameGeom.getAttribute('uv');
    for (let i = 0; i < fpos.count; i++) fuv.setXY(i, (fpos.getX(i) + ow / 2) / ow, (fpos.getY(i) + oh / 2) / oh);

    item.photoMesh.geometry = photoGeom;
    item.back.geometry = backGeom;
    item.matMesh.geometry = item.geoms[2];
    item.lipMesh.geometry = item.geoms[3];
    item.frameMesh.geometry = frameGeom;
  }

  /** 聚焦时才加载高清纹理（来自未压缩原图），避免 26 张原图同时占满显存。 */
  _requestHiRes(item) {
    if (item.hiState !== 'none' || item.disposed) return;
    item.hiState = 'loading';
    const token = ++item.hiToken;
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => {
      img.onload = img.onerror = null;   // 清空 src 会触发 error 事件，先摘掉处理函数
      if (item.disposed || item.hiToken !== token) return;
      const tex = this._newPhotoTexture();
      tex.image = drawScaled(img, HI_MAX);
      tex.needsUpdate = true;
      item.hiTex?.dispose();
      item.hiTex = tex;
      item.photoMat.map = tex;
      item.photoMat.needsUpdate = true;
      item.hiState = 'ready';
      img.src = '';
    };
    img.onerror = () => {
      img.onload = img.onerror = null;
      if (item.hiToken === token) item.hiState = 'none';
    };
    img.src = item.dataUrl;
  }

  _releaseHiRes(item) {
    item.hiToken++;
    if (item.hiTex) {
      item.photoMat.map = item.tex;
      item.photoMat.needsUpdate = true;
      item.hiTex.dispose();
      item.hiTex = null;
    }
    item.hiState = 'none';
  }

  addPhoto({ id, dataUrl, isSample = false, isReplica = false }) {
    if (this.items.some((it) => it.id === id)) return;

    const cardGroup = new THREE.Group();
    cardGroup.scale.setScalar(0.001);
    cardGroup.visible = false;

    const tex = this._newPhotoTexture();
    const common = { transparent: true, toneMapped: false, depthWrite: false, depthTest: true, side: THREE.DoubleSide };

    const photoMat = new THREE.MeshBasicMaterial({ ...common, map: tex, opacity: 1 });
    const matMat = new THREE.MeshBasicMaterial({ ...common, color: '#f3ead6', opacity: 1 });
    const lipMat = new THREE.MeshBasicMaterial({ ...common, color: '#6e4a22', opacity: 1 });
    const frameMat = new THREE.MeshBasicMaterial({
      ...common,
      map: this.sharedFrameTex,
      color: new THREE.Color('#ffffff').lerp(this.themeAccent, 0.15),
      opacity: 0,
    });

    const placeholder = new THREE.BufferGeometry();
    const frameMesh = new THREE.Mesh(placeholder, frameMat);
    const lipMesh = new THREE.Mesh(placeholder, lipMat);
    const matMesh = new THREE.Mesh(placeholder, matMat);
    const photoMesh = new THREE.Mesh(placeholder, photoMat);
    const back = new THREE.Mesh(placeholder, photoMat);
    frameMesh.position.z = 0;
    lipMesh.position.z = 0.004;
    matMesh.position.z = 0.008;
    photoMesh.position.z = 0.020;
    back.rotation.y = Math.PI;
    back.position.z = -photoMesh.position.z;

    const coin = new THREE.Group();
    coin.add(frameMesh, lipMesh, matMesh, back, photoMesh);
    cardGroup.add(coin);
    this.group.add(cardGroup);

    const seed = (this.items.length * 1.618 + 0.37) % 1;
    const item = {
      id,
      dataUrl,
      isSample,
      isReplica,
      aspect: 1,
      cardW: 1,
      cardH: 1,
      radius: 0.6,
      geoms: [],
      cardGroup,
      coin,
      back,
      frameMesh,
      lipMesh,
      matMesh,
      photoMesh,
      photoMat,
      matMat,
      lipMat,
      frameMat,
      tex,
      hiTex: null,
      hiState: 'none',
      hiToken: 0,
      hiLastFocused: -Infinity,
      disposed: false,
      treeBase: new THREE.Vector3(),
      scatterBase: new THREE.Vector3(),
      targetPos: new THREE.Vector3(),
      screenPos: new THREE.Vector2(),
      baseScreenPos: new THREE.Vector2(),
      screenRadius: 0,
      depth: 0,
      phase: seed * Math.PI * 2,
      isFocused: false,
      flipTime: FLIP_SECONDS,
      flipStart: 0,
      currentOpacity: 0,
      sortDepth: 0,
    };
    this._applyAspect(item, 1);
    this.items.push(item);

    // 先载入缩略纹理（保持原始比例，不裁剪成正方形），照片按真实宽高比显示
    const img = new Image();
    img.decoding = 'async';
    if (/^https?:\/\//i.test(dataUrl)) img.crossOrigin = 'anonymous';
    img.onload = () => {
      img.onload = null;
      if (item.disposed) return;
      const w = img.naturalWidth || img.width;
      const h = img.naturalHeight || img.height;
      tex.image = drawScaled(img, THUMB_MAX);
      tex.needsUpdate = true;
      if (w && h) this._applyAspect(item, w / h);
      img.src = '';
    };
    img.src = dataUrl;

    this._relayout();
  }

  removePhoto(id) {
    const idx = this.items.findIndex((it) => it.id === id);
    if (idx === -1) return;
    const [item] = this.items.splice(idx, 1);
    this._disposeItem(item);
    this._relayout();
  }

  clear() {
    for (const item of this.items) {
      this._disposeItem(item);
    }
    this.items = [];
  }

  _disposeItem(item) {
    item.disposed = true;
    item.hiToken++;
    this.group.remove(item.cardGroup);
    item.tex.dispose();
    item.hiTex?.dispose();
    for (const geom of item.geoms) geom.dispose();
    item.photoMat.dispose();
    item.matMat.dispose();
    item.lipMat.dispose();
    item.frameMat.dispose();
  }

  _relayout() {
    const total = this.items.length;
    if (!total) return;

    for (let i = 0; i < total; i++) {
      const item = this.items[i];
      // 树形挂件布局：沿外层螺旋轮廓均匀攀升，避开底座与顶星
      const t = total === 1 ? 0.44 : 0.16 + (i / (total - 1)) * 0.62;
      const [r0, , y0] = helixPoint(t);
      const r = r0 * 1.12 + 0.85;   // 在树身外侧一圈，形成环绕
      const a = i * GOLDEN_ANGLE + 0.5;
      item.treeBase.set(r * Math.cos(a), y0, r * Math.sin(a));

      // 星云态画廊环布局
      const sa = (i / total) * Math.PI * 2 + 0.4;
      const sr = 6.8 + (i % 3) * 1.5;
      const sy = 2.2 + ((i * 0.618) % 1) * 5.0;
      item.scatterBase.set(sr * Math.cos(sa), sy, sr * Math.sin(sa));
    }
  }

  pickNearestToScreenPoint(camera, ndcX = 0, ndcY = 0, excludeId = null, maxDist = Infinity) {
    if (!this.items.length) return null;
    let bestId = null;
    let bestDist = Infinity;

    for (const item of this.items) {
      if (this.items.length > 1 && item.id === excludeId) continue;
      if (Number.isFinite(maxDist) && !item.cardGroup.visible) continue;
      item.cardGroup.getWorldPosition(this._worldPos);
      this._projVec.copy(this._worldPos).project(camera);
      // 过滤相机背面的点
      if (this._projVec.z < -1 || this._projVec.z > 1) continue;
      const d = Math.hypot(this._projVec.x - ndcX, this._projVec.y - ndcY);
      if (d <= maxDist && d < bestDist) {
        bestDist = d;
        bestId = item.id;
      }
    }
    return bestId || (Number.isFinite(maxDist) ? null : this.items[0].id);
  }

  focusFlipRemaining(photoId) {
    const item = this.items.find((photo) => photo.id === photoId);
    if (!item) return 0;
    return item.isFocused ? FLIP_SECONDS - item.flipTime : FLIP_SECONDS;
  }

  pickAtScreenPoint(camera, ndcX, ndcY, viewportHeight, padding = 0, occlusionDepth = Infinity) {
    if (!this.shouldRender() || Math.abs(ndcX) > 1 || Math.abs(ndcY) > 1) return null;
    camera.updateMatrixWorld();
    this._raycaster.setFromCamera(this._pointer.set(ndcX, ndcY), camera);
    const focalHeight = camera.projectionMatrix.elements[5] * viewportHeight * 0.5;
    let directId = null;
    let nearest = Infinity;
    let edgeId = null;
    let ambiguousEdge = false;

    for (const item of this.items) {
      if (!item.cardGroup.visible || item.currentOpacity < 0.55) continue;
      item.photoMesh.updateWorldMatrix(true, false);
      const matrix = item.photoMesh.matrixWorld;
      const viewDepth = -this._worldPos.setFromMatrixPosition(matrix).applyMatrix4(camera.matrixWorldInverse).z;
      if (viewDepth <= camera.near || viewDepth >= camera.far) continue;

      // 在徽章自己的平面内测半径，跟随实际缩放、角度及远近。
      const ray = this._localRay.copy(this._raycaster.ray).applyMatrix4(this._inverse.copy(matrix).invert());
      if (Math.abs(ray.direction.z) < 1e-5) continue;
      const t = -ray.origin.z / ray.direction.z;
      if (t <= 0) continue;
      ray.at(t, this._worldPos);
      // 到画框外沿的距离：在框内为 0，框外为到最近边的距离
      const hw = item.cardW / 2;
      const hh = item.cardH / 2;
      const outside = Math.hypot(Math.max(Math.abs(this._worldPos.x) - hw, 0), Math.max(Math.abs(this._worldPos.y) - hh, 0));
      if (Number.isFinite(occlusionDepth)) {
        const hitDepth = -this._worldPos.applyMatrix4(matrix).applyMatrix4(camera.matrixWorldInverse).z;
        if (hitDepth > occlusionDepth) continue;
      }
      const scale = item.cardGroup.scale.x;
      const distance = t * scale;
      if (outside === 0 && distance < nearest) {
        directId = item.id;
        nearest = distance;
      } else if (padding && outside > 0 &&
        outside <= (padding * viewDepth) / (focalHeight * scale)) {
        ambiguousEdge ||= edgeId !== null;
        edgeId = item.id;
      }
    }
    return directId || (ambiguousEdge ? null : edgeId);
  }

  _spaceCards(camera, morph, scale, tanHalfFov) {
    // 保留 3D 轨道深度，用相机平面的小幅偏移给相邻圆片腾出间距。
    const layout = this._layoutList;
    layout.length = 0;
    const aspect = camera.aspect;
    const compact = aspect < 0.9;
    let fitX = 1;
    let fitY = compact ? 1.22 : 1;
    for (const item of this.items) {
      item.depth = -this._projVec.copy(item.targetPos).applyMatrix4(camera.matrixWorldInverse).z;
      if (item.depth <= camera.near) continue;
      const halfHeight = item.depth * tanHalfFov;
      this._projVec.copy(item.targetPos).project(camera);
      item.screenPos.set(this._projVec.x * aspect, this._projVec.y);
      item.screenRadius = Math.min(0.24, item.radius * scale / halfHeight);
      if (compact) {
        const margin = item.screenRadius + 0.025;
        fitX = Math.min(fitX, (aspect - margin) / Math.max(0.01, Math.abs(item.screenPos.x)));
        fitY = Math.min(fitY, (0.84 - margin) / Math.max(0.01, Math.abs(item.screenPos.y)));
      } else if (Math.abs(item.screenPos.x) > aspect || Math.abs(item.screenPos.y) > 1) {
        continue;
      }
      item.baseScreenPos.copy(item.screenPos);
      layout.push(item);
    }

    for (const item of layout) {
      item.screenPos.x *= Math.max(0, fitX);
      item.screenPos.y *= fitY;
    }
    for (let pass = 0; pass < 4; pass++) {
      for (let i = 0; i < layout.length; i++) {
        const a = layout[i];
        for (let j = i + 1; j < layout.length; j++) {
          const b = layout[j];
          const dx = b.screenPos.x - a.screenPos.x;
          const dy = b.screenPos.y - a.screenPos.y;
          const gap = a.screenRadius + b.screenRadius + 0.026;
          const distance = Math.hypot(dx, dy);
          if (distance >= gap) continue;
          const push = (gap - distance) * 0.5;
          const x = distance > 1e-6 ? dx / distance * push : push;
          const y = distance > 1e-6 ? dy / distance * push : 0;
          a.screenPos.x = clamp(a.screenPos.x - x, -aspect + a.screenRadius, aspect - a.screenRadius);
          a.screenPos.y = clamp(a.screenPos.y - y, -1 + a.screenRadius, 1 - a.screenRadius);
          b.screenPos.x = clamp(b.screenPos.x + x, -aspect + b.screenRadius, aspect - b.screenRadius);
          b.screenPos.y = clamp(b.screenPos.y + y, -1 + b.screenRadius, 1 - b.screenRadius);
        }
      }
    }

    this._camRight.setFromMatrixColumn(camera.matrixWorld, 0);
    this._camUp.setFromMatrixColumn(camera.matrixWorld, 1);
    for (const item of layout) {
      const worldFactor = item.depth * tanHalfFov * morph;
      item.targetPos.addScaledVector(this._camRight, (item.screenPos.x - item.baseScreenPos.x) * worldFactor);
      item.targetPos.addScaledVector(this._camUp, (item.screenPos.y - item.baseScreenPos.y) * worldFactor);
    }
  }

  update(dt, elapsed, camera, mode, focusedId, scatterFactor, introProgress, hoveredId = null) {
    if (!this.hasVisiblePhotos()) return;

    const introReveal = smoothstep(0.68, 0.96, introProgress);
    if (introReveal <= 0.001) {
      this.group.visible = false;
      return;
    }
    this.group.visible = true;

    const morph = smoothstep(0.0, 1.0, scatterFactor);
    const scatterReveal = smoothstep(0.18, 0.72, scatterFactor);
    // 相机在水平面上的朝向，用来判断照片位于树的正面还是背面
    const camLen = Math.hypot(camera.position.x, camera.position.z) || 1;
    const camDirX = camera.position.x / camLen;
    const camDirZ = camera.position.z / camLen;
    const spinTree = elapsed * 0.065;
    const cosT = Math.cos(spinTree);
    const sinT = Math.sin(spinTree);
    const spinScatter = elapsed * 0.025;
    const cosS = Math.cos(spinScatter);
    const sinS = Math.sin(spinScatter);

    camera.updateMatrixWorld();
    camera.getWorldDirection(this._camDir);
    const fovRad = (camera.fov * Math.PI) / 180;
    const tanHalfFov = Math.tan(fovRad * 0.5);
    let maxOpacity = 0;
    this._sortList.length = 0;
    const galleryScale = (TREE_PHOTO_SCALE + (GALLERY_SCALE - TREE_PHOTO_SCALE) * scatterReveal) * introReveal
      * Math.min(1, 0.80 + camera.aspect * 0.20)
      * clamp(Math.sqrt(14 / this.items.length), 0.76, 1);

    for (const item of this.items) {
      const tx = item.treeBase.x * cosT - item.treeBase.z * sinT;
      const tz = item.treeBase.x * sinT + item.treeBase.z * cosT;
      const floatPhase = elapsed * 0.65 + item.phase;
      const sx = item.scatterBase.x * cosS - item.scatterBase.z * sinS + Math.cos(floatPhase * 0.73) * 0.18;
      const sz = item.scatterBase.x * sinS + item.scatterBase.z * cosS;
      const sy = item.scatterBase.y + Math.sin(floatPhase) * 0.20;
      item.targetPos.set(tx + (sx - tx) * morph, item.treeBase.y + (sy - item.treeBase.y) * morph, tz + (sz - tz) * morph);
    }
    if (scatterReveal > 0.01) this._spaceCards(camera, morph, galleryScale, tanHalfFov);

    for (const item of this.items) {
      const isFocused = mode === 'FOCUS' && item.id === focusedId;
      const isHovered = mode === 'SCATTER' && item.id === hoveredId;

      // 环绕树身时：位于树背面的照片淡出并略微缩小，营造前后层次；星云圆环态不受影响
      const tp = item.targetPos;
      const treeR = Math.max(0.6, Math.hypot(tp.x, tp.z));
      const facing = (tp.x * camDirX + tp.z * camDirZ) / treeR;   // -1 背面 ... +1 正面
      const front = smoothstep(-0.85, 0.25, facing);
      const depthFade = 1 + (TREE_BACK_OPACITY + (1 - TREE_BACK_OPACITY) * front - 1) * (1 - scatterReveal);
      const depthScale = 1 + (0.84 + 0.16 * front - 1) * (1 - scatterReveal);

      const targetScale = isFocused ? 1 : galleryScale * depthScale;
      const targetOpacity = isFocused ? 1 : (mode === 'FOCUS' ? 0.16 : 1) * depthFade * introReveal;
      const targetPos = this._targetPos.copy(item.targetPos);

      if (isFocused) {
        // 聚焦：整张照片连画框完整显示，最多占屏幕 78% 高度 / 80% 宽度
        const fitW = (item.cardW * 0.5) / (0.80 * tanHalfFov * Math.max(0.4, camera.aspect));
        const fitH = (item.cardH * 0.5) / (0.78 * tanHalfFov);
        const focusDist = clamp(Math.max(fitW, fitH), 1.2, 7);

        targetPos.copy(camera.position).addScaledVector(this._camDir, focusDist);
        if (!item.isFocused) {
          item.flipTime = 0;
          item.flipStart = item.coin.rotation.y % TURN;
        }
      }
      item.isFocused = isFocused;
      if (isFocused) {
        item.hiLastFocused = elapsed;
        this._requestHiRes(item);
      } else if (item.hiState !== 'none' && elapsed - item.hiLastFocused > HI_RELEASE_SECONDS) {
        this._releaseHiRes(item);
      }
      if (item.flipTime < FLIP_SECONDS) {
        item.flipTime = Math.min(FLIP_SECONDS, item.flipTime + dt);
        const t = item.flipTime / FLIP_SECONDS;
        const end = (2 + Math.ceil(item.flipStart / TURN)) * TURN;
        item.coin.rotation.y = THREE.MathUtils.lerp(item.flipStart, end, smoothstep(0, 1, t));
        item.coin.rotation.z = 0.12 * Math.sin(Math.PI * t);
      }

      this._lookDummy.position.copy(targetPos);
      this._lookDummy.lookAt(camera.position);
      if (!isFocused) this._lookDummy.rotateZ(0.037 * Math.sin(elapsed * 0.65 + item.phase));

      const posSpeed = 1 - Math.exp(-dt * (isFocused ? 6.2 : 5.5));
      item.cardGroup.position.lerp(targetPos, posSpeed);
      item.cardGroup.quaternion.slerp(this._lookDummy.quaternion, posSpeed);

      const curScale = item.cardGroup.scale.x;
      const nextScale = curScale + (targetScale - curScale) * posSpeed;
      item.cardGroup.scale.setScalar(nextScale);

      item.currentOpacity += (targetOpacity - item.currentOpacity) * (1 - Math.exp(-dt * 8));
      if (targetOpacity === 0 && item.currentOpacity < 0.004) {
        item.currentOpacity = 0;
      }

      const visibleCard = item.currentOpacity > 0.004;
      item.cardGroup.visible = visibleCard;
      if (visibleCard) {
        item.photoMat.opacity = item.currentOpacity;
        item.matMat.opacity = item.currentOpacity;
        item.lipMat.opacity = item.currentOpacity;
        item.frameMat.opacity += (item.currentOpacity * (isHovered ? 1 : 0.88) - item.frameMat.opacity) * (1 - Math.exp(-dt * 12));
        item.sortDepth = isFocused ? -1 : -this._projVec.copy(item.cardGroup.position).applyMatrix4(camera.matrixWorldInverse).z;
        this._sortList.push(item);
        maxOpacity = Math.max(maxOpacity, item.currentOpacity);
      }
    }

    // 按相机深度由远到近叠放，聚焦照片始终在最上层。
    if (this._sortList.length > 0) {
      this._sortList.sort((a, b) => b.sortDepth - a.sortDepth);
      for (let i = 0; i < this._sortList.length; i++) {
        const it = this._sortList[i];
        const order = i * 5;
        it.frameMesh.renderOrder = order;
        it.lipMesh.renderOrder = order + 1;
        it.matMesh.renderOrder = order + 2;
        it.back.renderOrder = order + 3;
        it.photoMesh.renderOrder = order + 4;
      }
    }

    this.anyOpacityVisible = maxOpacity > 0.004;
    this.group.visible = this.anyOpacityVisible;
  }

  dispose() {
    this.clear();
    this.sharedFrameTex.dispose();
  }
}
