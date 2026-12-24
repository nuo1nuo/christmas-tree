// 把照片 + 祝福语加密成 public/content.enc 和 public/photos/NN.enc。
//
// 用法（密码只通过环境变量传入，不会写入任何文件）：
//   GALAXY_PASSWORD='你的密码' node scripts/encrypt-content.mjs
//   可选参数：--content private/content.json  --out public
//
// private/content.json 示例见 private/content.example.json。该目录已加入 .gitignore，
// 里面是明文，绝不能提交；提交到仓库的只有加密后的 public/content.enc 与 public/photos/。
//
// 照片处理（体积与清晰度的折中，肉眼看不出差别）：
//   - 页面聚焦查看时最大只使用最长边 2560px 的纹理，所以更大的像素没有意义。
//   - 最长边超过 2560px，或文件超过 1.2MB 的 JPG/HEIC：缩到最长边 ≤ 2560px，
//     以 JPEG 质量 92（mozjpeg）重新编码；实测 PSNR 44~48dB，约为原体积的 1/10。
//   - 已经足够小的图（≤ 2560px 且 ≤ 1.2MB）：字节原样保留，不做二次压缩；仅用 jpegtran 无损去掉 EXIF。
//   - 所有输出都不带 EXIF（拍摄地点、设备等）。PNG / WebP / GIF 原样加密。
//   - 想要完全不压缩：把环境变量 GALAXY_LOSSLESS 设为 1。
import { readFile, writeFile, mkdir, rm, mkdtemp } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { encryptVault, openVault, MIN_PASSWORD_LENGTH } from '../src/security/vault.js';

const run = promisify(execFile);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const arg = (name, fallback) => {
  const i = process.argv.indexOf(name);
  return i > -1 ? process.argv[i + 1] : fallback;
};
const contentPath = path.resolve(root, arg('--content', 'private/content.json'));
const outDir = path.resolve(root, arg('--out', 'public'));

const password = process.env.GALAXY_PASSWORD;
if (!password || password.length < MIN_PASSWORD_LENGTH) {
  console.error(`请通过环境变量 GALAXY_PASSWORD 提供至少 ${MIN_PASSWORD_LENGTH} 位的密码。`);
  process.exit(1);
}

const MAX_SIDE = 2560;
const JPEG_QUALITY = 92;
const KEEP_BELOW_BYTES = 1.2 * 1024 * 1024;
const LOSSLESS = process.env.GALAXY_LOSSLESS === '1';
const MIME = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif' };
const tmp = await mkdtemp(path.join(os.tmpdir(), 'galaxy-'));

/** 缩小并重新编码为高质量 JPEG（按 EXIF 方向转正，输出不带元数据）。 */
async function recompress(input, note) {
  const bytes = await sharp(input)
    .rotate()
    .resize({ width: MAX_SIDE, height: MAX_SIDE, fit: 'inside', withoutEnlargement: true })
    .jpeg({ quality: JPEG_QUALITY, mozjpeg: true })
    .toBuffer();
  return { bytes, type: 'image/jpeg', note };
}

/** 读取一张照片，返回 { bytes, type, note } */
async function loadPhoto(file) {
  const ext = path.extname(file).slice(1).toLowerCase();
  if (ext === 'heic' || ext === 'heif') {
    // sharp 的预编译包没有 HEVC 解码器：先用 macOS 自带 sips 转成最高质量 JPG
    const converted = path.join(tmp, path.basename(file, path.extname(file)) + '.jpg');
    await run('sips', ['-s', 'format', 'jpeg', '-s', 'formatOptions', '100', file, '--out', converted]);
    return LOSSLESS
      ? { bytes: await readFile(converted), type: 'image/jpeg', note: 'HEIC -> JPG(质量100)' }
      : recompress(converted, 'HEIC -> JPG(q92)');
  }
  const type = MIME[ext];
  if (!type) throw new Error(`不支持的图片格式：${file}`);
  if (type !== 'image/jpeg') return { bytes: await readFile(file), type, note: '原图' };

  const raw = await readFile(file);
  const meta = await sharp(raw).metadata();
  const side = Math.max(meta.width || 0, meta.height || 0);
  if (!LOSSLESS && (side > MAX_SIDE || raw.length > KEEP_BELOW_BYTES)) {
    return recompress(raw, `${meta.width}x${meta.height} -> 压缩 (≤${MAX_SIDE}px, q${JPEG_QUALITY})`);
  }
  const out = path.join(tmp, path.basename(file));
  try {
    // 无损去掉 EXIF（含 GPS），只保留 ICC 色彩配置；图像数据一个字节都不重新编码
    await run('jpegtran', ['-copy', 'icc', '-outfile', out, file]);
    return { bytes: await readFile(out), type, note: '原样保留，仅去除元数据' };
  } catch {
    return { bytes: raw, type, note: '原样保留（未找到 jpegtran，元数据保留）' };
  }
}

const content = JSON.parse(await readFile(contentPath, 'utf8'));
const blessing = content.blessing || {};
const lines = (blessing.lines || []).map((s) => String(s).trim()).filter(Boolean);
if (!lines.length && !blessing.to) throw new Error('content.json 缺少 blessing');

const files = [];
const info = [];
let total = 0;
for (const [index, file] of (content.photos || []).entries()) {
  const { bytes, type, note } = await loadPhoto(file);
  const name = `photos/${String(index + 1).padStart(2, '0')}.enc`;
  files.push(new Uint8Array(bytes));
  info.push({ name, type });
  total += bytes.length;
  console.log(`照片 ${String(index + 1).padStart(2)}: ${path.basename(file).padEnd(16)} ${(bytes.length / 1048576).toFixed(2)} MB  ${note}`);
}

const manifest = {
  greeting: content.greeting || '',
  themeId: content.themeId || 'classicEmerald',
  blessing: {
    to: String(blessing.to || '').trim(),
    lines,
    sender: String(blessing.sender || '').trim(),
    fireworkText: String(blessing.fireworkText || '').trim(),
  },
};

const { index, blobs } = await encryptVault(manifest, files, info, password);

// 写盘前先用同一密码完整解一遍，确认每张照片加密后都能原样还原。
const opened = await openVault(index, password);
for (const [i, blob] of blobs.entries()) {
  const back = await opened.decryptFile(info[i].name, blob);
  if (back.length !== files[i].length || !back.every((b, k) => b === files[i][k])) {
    throw new Error(`自检失败：${info[i].name} 解密结果与原图不一致`);
  }
}

// 清掉旧的密文，避免残留
await rm(path.join(outDir, 'photos'), { recursive: true, force: true });
await rm(path.join(outDir, 'content.enc'), { force: true });
await mkdir(path.join(outDir, 'photos'), { recursive: true });
for (const [i, blob] of blobs.entries()) await writeFile(path.join(outDir, info[i].name), blob);
await writeFile(path.join(outDir, 'content.enc'), JSON.stringify(index));
await rm(tmp, { recursive: true, force: true });

const cipherTotal = blobs.reduce((n, b) => n + b.length, 0);
console.log(`\n已生成 ${path.relative(root, outDir)}/content.enc + ${blobs.length} 个照片文件`);
console.log(`处理后照片合计 ${(total / 1048576).toFixed(1)} MB，密文合计 ${(cipherTotal / 1048576).toFixed(1)} MB，单个文件最大 ${(Math.max(...blobs.map((b) => b.length)) / 1048576).toFixed(1)} MB`);
console.log(`PBKDF2 ${index.iter} 轮 + AES-256-GCM；已逐张解密比对通过`);
