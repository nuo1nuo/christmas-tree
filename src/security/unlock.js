import { openVault, WrongPasswordError } from './vault.js';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function download(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url} (${response.status})`);
  return new Uint8Array(await response.arrayBuffer());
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

  say('加载中…');
  submit.disabled = true;
  let index;
  try {
    const response = await fetch(url, { cache: 'no-cache' });
    if (!response.ok) throw new Error(String(response.status));
    index = await response.json();
  } catch {
    say('加载失败，请刷新页面重试', 'error');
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
      say('加载中…');
      try {
        const vault = await openVault(index, input.value);
        input.value = '';
        const { files = [], ...manifest } = vault.manifest;
        // 密码正确：逐张下载并解密照片。界面上始终只显示「加载中…」，不透露照片数量和进度
        const photos = [];
        for (const [i, file] of files.entries()) {
          const encrypted = await download(new URL(file.name, base).href);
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
          say('加载失败，请刷新页面重试', 'error');
        }
        busy = false;
        submit.disabled = false;
      }
    });
  });
}
