import assert from 'node:assert/strict';
import test from 'node:test';
import { encryptVault, openVault, WrongPasswordError, MIN_PASSWORD_LENGTH } from '../src/security/vault.js';

// 测试用密码和低迭代数（只为跑得快）；真实密码绝不出现在仓库里
const PASSWORD = 'test-password-for-unit-tests';
const fast = { iterations: 100_000 };
const manifest = { blessing: { to: 'TO: 测试', lines: ['第一行', '第二行'], sender: '署名' }, themeId: 'classicEmerald' };
const photoA = Uint8Array.from({ length: 5000 }, (_, i) => (i * 7 + 1) & 255);
const photoB = Uint8Array.from({ length: 300 }, (_, i) => (i * 13 + 5) & 255);
const info = [{ name: 'photos/01.enc', type: 'image/jpeg' }, { name: 'photos/02.enc', type: 'image/png' }];

const seal = () => encryptVault(manifest, [photoA, photoB], info, PASSWORD, fast);

test('a vault opens with the right password and every photo comes back byte for byte', async () => {
  const { index, blobs } = await seal();
  const vault = await openVault(index, PASSWORD);
  const { files, ...rest } = vault.manifest;
  assert.deepEqual(rest, manifest);
  assert.deepEqual(files, [
    { name: 'photos/01.enc', type: 'image/jpeg', size: 5000 },
    { name: 'photos/02.enc', type: 'image/png', size: 300 },
  ]);
  assert.deepEqual(await vault.decryptFile('photos/01.enc', blobs[0]), photoA);
  assert.deepEqual(await vault.decryptFile('photos/02.enc', blobs[1]), photoB);
});

test('the encrypted files contain no readable content', async () => {
  const { index, blobs } = await seal();
  const text = JSON.stringify(index);
  for (const secret of ['测试', '第一行', '署名', 'blessing', 'classicEmerald', 'image/jpeg']) {
    assert.ok(!text.includes(secret), `leaked in index: ${secret}`);
  }
  // 照片密文里不能直接出现原图的连续字节
  const needle = Buffer.from(photoA.subarray(100, 140));
  assert.ok(!Buffer.from(blobs[0]).includes(needle), 'photo bytes visible in ciphertext');
  assert.equal(blobs[0].length, 12 + photoA.length + 16, 'iv + data + gcm tag');
});

test('a wrong or empty password is rejected', async () => {
  const { index } = await seal();
  await assert.rejects(openVault(index, PASSWORD + 'x'), WrongPasswordError);
  await assert.rejects(openVault(index, PASSWORD.toUpperCase()), WrongPasswordError);
  await assert.rejects(openVault(index, ''), WrongPasswordError);
});

test('tampering with a photo, or swapping two photos, is detected', async () => {
  const { index, blobs } = await seal();
  const vault = await openVault(index, PASSWORD);
  const flipped = Uint8Array.from(blobs[0]);
  flipped[40] ^= 1;
  await assert.rejects(vault.decryptFile('photos/01.enc', flipped), /损坏或被替换/);
  // 把 02 的内容当成 01 交给解密：文件名参与认证，必须失败
  await assert.rejects(vault.decryptFile('photos/01.enc', blobs[1]), /损坏或被替换/);
  await assert.rejects(vault.decryptFile('photos/02.enc', blobs[0]), /损坏或被替换/);
  await assert.rejects(vault.decryptFile('photos/01.enc', blobs[0].subarray(0, 8)), /已损坏/);
});

test('tampering with the index (manifest, salt or iv) is detected', async () => {
  const { index } = await seal();
  const flip = (b64) => {
    const bytes = Buffer.from(b64, 'base64');
    bytes[0] ^= 1;
    return bytes.toString('base64');
  };
  await assert.rejects(openVault({ ...index, salt: flip(index.salt) }, PASSWORD), WrongPasswordError);
  await assert.rejects(openVault({ ...index, manifest: { ...index.manifest, data: flip(index.manifest.data) } }, PASSWORD), WrongPasswordError);
  await assert.rejects(openVault({ ...index, manifest: { ...index.manifest, iv: flip(index.manifest.iv) } }, PASSWORD), WrongPasswordError);
});

test('every encryption uses fresh salt and ivs', async () => {
  const a = await seal();
  const b = await seal();
  assert.notEqual(a.index.salt, b.index.salt);
  assert.notEqual(a.index.manifest.iv, b.index.manifest.iv);
  assert.notDeepEqual(a.blobs[0], b.blobs[0]);
  assert.notDeepEqual(a.blobs[0].subarray(0, 12), a.blobs[1].subarray(0, 12), 'each photo has its own iv');
});

test('short passwords and malformed vault files are refused', async () => {
  await assert.rejects(encryptVault(manifest, [photoA], [info[0]], 'a'.repeat(MIN_PASSWORD_LENGTH - 1), fast), /至少/);
  await assert.rejects(encryptVault(manifest, [photoA, photoB], [info[0]], PASSWORD, fast), /数量不一致/);
  const { index } = await seal();
  await assert.rejects(openVault({ ...index, v: 1 }, PASSWORD), /不受支持/);
  await assert.rejects(openVault({ ...index, iter: 1 }, PASSWORD), /异常/);
  await assert.rejects(openVault(null, PASSWORD), /不受支持/);
});
