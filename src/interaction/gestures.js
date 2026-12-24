// 手势判定：移植自 Simple53/Christmas_Tree_Album 的 InputManager（阈值保持一致）。
// 输入是 MediaPipe 的 21 个手部关键点（x、y 为 0~1 的图像归一化坐标，未镜像）。
//
//   握拳 (FIST)      四指指尖都靠近手腕        -> 圣诞树环绕
//   张开 (OPEN)      四指指尖都远离手腕        -> 照片圆环
//   食指 (POINTING)  食指伸直、其余三指收起    -> 查看照片
//   倾斜 (TILT_*)    食指指向时，指尖相对指根左右偏移 -> 上一张 / 下一张

export const GESTURE = Object.freeze({
  FIST: 'FIST',
  OPEN: 'OPEN',
  POINTING: 'POINTING',
});

export const TILT = Object.freeze({
  LEFT: 'TILT_LEFT',
  RIGHT: 'TILT_RIGHT',
});

const FINGER_TIPS = [8, 12, 16, 20];
const FIST_MAX_DIST = 0.25;
const OPEN_MIN_DIST = 0.35;
const POINT_INDEX_MIN_DIST = 0.3;
const POINT_OTHERS_MAX_DIST = 0.25;
const TILT_OFFSET = 0.08;

const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

export function detectFist(lm) {
  const wrist = lm[0];
  let folded = 0;
  for (const tip of FINGER_TIPS) {
    if (dist(lm[tip], wrist) < FIST_MAX_DIST) folded++;
  }
  return folded >= 4;
}

export function detectOpenPalm(lm) {
  const wrist = lm[0];
  let open = 0;
  for (const tip of FINGER_TIPS) {
    if (dist(lm[tip], wrist) > OPEN_MIN_DIST) open++;
  }
  return open >= 4;
}

export function detectPointing(lm) {
  const wrist = lm[0];
  const indexOpen = dist(lm[8], wrist) > POINT_INDEX_MIN_DIST;
  const othersClosed =
    dist(lm[12], wrist) < POINT_OTHERS_MAX_DIST &&
    dist(lm[16], wrist) < POINT_OTHERS_MAX_DIST &&
    dist(lm[20], wrist) < POINT_OTHERS_MAX_DIST;
  return indexOpen && othersClosed;
}

/** 食指指向 > 握拳 > 张开；都不满足时返回 null（过渡姿势不触发任何动作）。 */
export function classifyHand(lm) {
  if (detectPointing(lm)) return GESTURE.POINTING;
  if (detectFist(lm)) return GESTURE.FIST;
  if (detectOpenPalm(lm)) return GESTURE.OPEN;
  return null;
}

/** 仅在食指指向时有意义：指尖相对食指根部（5 号点）的左右偏移。 */
export function detectTilt(lm) {
  if (lm[8].x < lm[5].x - TILT_OFFSET) return TILT.LEFT;
  if (lm[8].x > lm[5].x + TILT_OFFSET) return TILT.RIGHT;
  return null;
}
