import assert from 'node:assert/strict';
import test from 'node:test';
import { canvasPoint, setupPlaybackControls } from '../src/ui/MobileUI.js';

function mockBody(t) {
  const classes = new Set();
  const previous = globalThis.document;
  globalThis.document = {
    body: {
      classList: {
        add: (name) => classes.add(name),
        remove: (name) => classes.delete(name),
        contains: (name) => classes.has(name),
        toggle: (name, force) => (force ? classes.add(name) : classes.delete(name)),
      },
    },
  };
  t.after(() => { globalThis.document = previous; });
  return classes;
}

test('desktop does not set up playback controls', (t) => {
  mockBody(t);
  assert.equal(setupPlaybackControls(false), undefined);
});

test('on mobile, playback hides the controls and a tap shows or hides them again', (t) => {
  const classes = mockBody(t);
  const hideToolbar = t.mock.fn();
  const controls = setupPlaybackControls(true, hideToolbar);

  assert.equal(classes.has('mobile-playback'), false);
  controls.toggleControls();   // 没在播放时点击无效
  assert.equal(classes.has('playback-controls-hidden'), false);

  controls.setPlaying(true);
  assert.equal(classes.has('mobile-playback'), true);
  assert.equal(classes.has('playback-controls-hidden'), true, 'controls start hidden while playing');
  assert.equal(hideToolbar.mock.callCount(), 1);

  for (const hidden of [false, true, false, true]) {
    controls.toggleControls();
    assert.equal(classes.has('playback-controls-hidden'), hidden);
  }

  // 工具栏被收起的次数：开始播放 1 次 + 四次点击里两次是「隐藏」
  assert.equal(hideToolbar.mock.callCount(), 3);
  controls.setPlaying(true);   // 重复设置同一状态没有任何副作用
  assert.equal(hideToolbar.mock.callCount(), 3);

  controls.setPlaying(false);
  assert.equal(classes.has('mobile-playback'), false);
  assert.equal(classes.has('playback-controls-hidden'), false, 'controls are back once playback ends');
});

test('there is no landscape button or rotation any more', async () => {
  const { readFile } = await import('node:fs/promises');
  const html = await readFile(new URL('../index.html', import.meta.url), 'utf8');
  assert.ok(!html.includes('横屏'));
  assert.ok(!html.includes('btn-landscape'));
  assert.ok(!html.includes('btn-toolbar-landscape'));
  const css = await readFile(new URL('../src/style.css', import.meta.url), 'utf8');
  assert.ok(!css.includes('landscape'));
});

test('canvas points are plain offsets from the canvas corner', () => {
  const canvas = { getBoundingClientRect: () => ({ left: 10, top: 20, right: 400 }) };
  assert.deepEqual(canvasPoint(canvas, 110, 70), [100, 50]);
});
