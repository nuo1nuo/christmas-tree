// 内容加密：PBKDF2-SHA256 派生密钥 + AES-256-GCM。
// 构建脚本（Node）与浏览器共用同一份实现，只依赖标准 WebCrypto。
//
// 文件布局（v2）：
//   content.enc      JSON：{ v, kdf, hash, iter, salt, manifest:{ iv, data } }
//                    manifest 解密后是祝福语等信息，以及每张照片的文件名、大小、类型。
//   photos/NN.enc    二进制：[12 字节 iv][AES-GCM 密文（末尾带 16 字节认证标签）]
//
// 只做一次 PBKDF2（慢），再用同一把密钥给每个文件加密，每个文件使用独立随机 iv。
// 附加认证数据（AAD）绑定了文件名，所以文件被替换、调换顺序都会解密失败。

export const VAULT_VERSION = 2;
export const DEFAULT_ITERATIONS = 600_000;
export const MIN_PASSWORD_LENGTH = 12;
const IV_BYTES = 12;
const enc = new TextEncoder();
const aad = (name) => enc.encode(`galaxy-private-v2:${name}`);

const subtle = () => globalThis.crypto.subtle;

function toBase64(bytes) {
  let s = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) s += String.fromCharCode(...bytes.subarray(i, i + chunk));
  return btoa(s);
}

function fromBase64(text) {
  const bin = atob(text);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export class WrongPasswordError extends Error {
  constructor() {
    super('密码不正确');
    this.name = 'WrongPasswordError';
  }
}

async function deriveKey(password, salt, iterations) {
  const material = await subtle().importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveKey']);
  return subtle().deriveKey(
    { name: 'PBKDF2', hash: 'SHA-256', salt, iterations },
    material,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}

async function seal(key, bytes, name) {
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(IV_BYTES));
  const cipher = new Uint8Array(await subtle().encrypt({ name: 'AES-GCM', iv, additionalData: aad(name) }, key, bytes));
  return { iv, cipher };
}

/**
 * 加密一整份内容。
 * @param {object} manifest  任意可 JSON 序列化的信息（祝福语等）
 * @param {Uint8Array[]} files  按顺序的文件内容（照片原始字节）
 * @param {{name:string,type:string}[]} fileInfo  与 files 一一对应的文件名与类型（写入 manifest）
 * @returns {{ index: object, blobs: Uint8Array[] }}  index 写成 content.enc；blobs[i] 写成对应的 photos/NN.enc
 */
export async function encryptVault(manifest, files, fileInfo, password, { iterations = DEFAULT_ITERATIONS } = {}) {
  if (typeof password !== 'string' || password.length < MIN_PASSWORD_LENGTH) {
    throw new Error(`密码至少需要 ${MIN_PASSWORD_LENGTH} 个字符`);
  }
  if (files.length !== fileInfo.length) throw new Error('files 与 fileInfo 数量不一致');
  const salt = globalThis.crypto.getRandomValues(new Uint8Array(16));
  const key = await deriveKey(password, salt, iterations);

  const blobs = [];
  const entries = [];
  for (const [i, bytes] of files.entries()) {
    const { name, type } = fileInfo[i];
    const { iv, cipher } = await seal(key, bytes, name);
    const blob = new Uint8Array(IV_BYTES + cipher.length);
    blob.set(iv, 0);
    blob.set(cipher, IV_BYTES);
    blobs.push(blob);
    entries.push({ name, type, size: bytes.length });
  }

  const sealed = await seal(key, enc.encode(JSON.stringify({ ...manifest, files: entries })), 'manifest');
  return {
    index: {
      v: VAULT_VERSION,
      kdf: 'PBKDF2',
      hash: 'SHA-256',
      iter: iterations,
      salt: toBase64(salt),
      manifest: { iv: toBase64(sealed.iv), data: toBase64(sealed.cipher) },
    },
    blobs,
  };
}

/**
 * 用密码打开 content.enc：成功返回 { manifest, decryptFile(name, bytes) }，密码错误抛 WrongPasswordError。
 */
export async function openVault(index, password) {
  if (!index || index.v !== VAULT_VERSION || index.kdf !== 'PBKDF2' || index.hash !== 'SHA-256') {
    throw new Error('加密文件格式不受支持');
  }
  if (!Number.isInteger(index.iter) || index.iter < 100_000 || index.iter > 5_000_000) {
    throw new Error('加密文件参数异常');
  }
  const key = await deriveKey(String(password), fromBase64(index.salt), index.iter);

  let manifest;
  try {
    const plain = await subtle().decrypt(
      { name: 'AES-GCM', iv: fromBase64(index.manifest.iv), additionalData: aad('manifest') },
      key,
      fromBase64(index.manifest.data)
    );
    manifest = JSON.parse(new TextDecoder().decode(plain));
  } catch {
    throw new WrongPasswordError();
  }

  return {
    manifest,
    async decryptFile(name, bytes) {
      if (bytes.length <= IV_BYTES) throw new Error('照片文件已损坏');
      try {
        const plain = await subtle().decrypt(
          { name: 'AES-GCM', iv: bytes.subarray(0, IV_BYTES), additionalData: aad(name) },
          key,
          bytes.subarray(IV_BYTES)
        );
        return new Uint8Array(plain);
      } catch {
        throw new Error('照片文件已损坏或被替换');
      }
    },
  };
}
