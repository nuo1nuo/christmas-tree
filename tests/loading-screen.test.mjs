import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';

// 开场加载界面只能显示「加载中…」，不能透露在加载照片、照片数量或进度
test('the unlock screen never mentions photos, counts or percentages while loading', async () => {
  const source = await readFile(new URL('../src/security/unlock.js', import.meta.url), 'utf8');
  const said = [...source.matchAll(/say\(([^)]*)\)/g)].map((m) => m[1]);
  assert.ok(said.length > 0);
  for (const call of said) {
    assert.ok(!/照片|张|%|files\.length|pct/.test(call), `loading text leaks detail: say(${call})`);
  }
  assert.ok(said.filter((c) => c.includes('加载中…')).length >= 2, 'uses the plain loading text');
});
