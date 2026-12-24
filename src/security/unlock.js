import { openVault, WrongPasswordError } from './vault.js';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** 下载一个文件并回调累计字节数，用来显示加载进度。 */
async function download(url, onBytes) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url} (${response.status})`);
  if (!response.body) {
    const bytes = new Uint8Array(await response.arrayBuffer());
    onBytes(bytes.length);
    return bytes;
  }
  const reader = response.body.getReader();
  const parts = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value);
    size += value.length;
    onBytes(value.length);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const part of parts) {
    bytes.set(part, offset);
    offset += part.length;
  }
  return bytes;
}

/**
 * 显示密码界面并返回解密后的内容：{ greeting, themeId, blessing, photos:[{ id, url }] }。
 * url 是浏览器内存里的 blob 地址，照片原图字节不经过任何压缩。
 * 密码只在本页面内存里使用，不写入 localStorage / URL，也不发往任何服务器。
 */
export async function unlockContent({ url, root }) {
  const form = root.querySelector('#unlock-form');
  const input = root.querySelector('#unlock-password');
  const submit = root.querySelector('#unlock-submit');
  const toggle = root.querySelector('#unlock-toggle');
  const message = root.querySelector('#unlock-message');

  const say = (text, kind = '') => {
    message.textContent = text;
    message.dataset.kind = kind;
  };

  say('正在读取加密内容…');
  submit.disabled = true;
  let index;
  try {
    const response = await fetch(url, { cache: 'no-cache' });
    if (!response.ok) throw new Error(String(response.status));
    index = await response.json();
  } catch {
    say('找不到加密内容文件（content.enc），请先运行加密脚本生成。', 'error');
    return new Promise(() => {});   // 没有内容可解锁，停在这里
  }
  say('');
  submit.disabled = false;
  input.focus();

  toggle.addEventListener('click', () => {
    const show = input.type === 'password';
    input.type = show ? 'text' : 'password';
    toggle.textContent = show ? '隐藏' : '显示';
  });

  const base = new URL('.', new URL(url, location.href)).href;

  return new Promise((resolve) => {
    let busy = false;
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (busy || !input.value) return;
      busy = true;
      submit.disabled = true;
      say('正在验证密码…');
      try {
        const vault = await openVault(index, input.value);
        input.value = '';
        const { files = [], ...manifest } = vault.manifest;

        // 密码正确：逐张下载并解密照片，显示进度
        const totalBytes = files.reduce((n, f) => n + f.size, 0) || 1;
        let received = 0;
        let lastShown = 0;
        const progress = (count) => {
          received += count;
          const pct = Math.min(99, Math.floor((received / totalBytes) * 100));
          if (pct !== lastShown) {
            lastShown = pct;
            say(`正在加载照片 ${pct}%（共 ${files.length} 张）`);
          }
        };
        say(`正在加载照片 0%（共 ${files.length} 张）`);
        const photos = [];
        for (const [i, file] of files.entries()) {
          const encrypted = await download(new URL(file.name, base).href, progress);
          const bytes = await vault.decryptFile(file.name, encrypted);
          photos.push({ id: `photo-${i + 1}`, url: URL.createObjectURL(new Blob([bytes], { type: file.type })) });
        }

        root.classList.add('is-opening');
        setTimeout(() => root.remove(), 700);
        resolve({ ...manifest, photos });
      } catch (error) {
        if (error instanceof WrongPasswordError) {
          await sleep(500);   // 轻微延迟，减缓连续试错
          say('密码不对，请再试一次', 'error');
          root.classList.remove('is-shaking');
          void root.offsetWidth;
          root.classList.add('is-shaking');
          input.select();
        } else {
          say(error.message || '加载失败，请刷新后重试', 'error');
        }
        busy = false;
        submit.disabled = false;
      }
    });
  });
}
