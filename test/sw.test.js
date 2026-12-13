// sw.js の保存ファイル一覧に漏れがないかを確かめる（漏れると、通信がないときにそのファイルだけ読めない）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const root = new URL('..', import.meta.url).pathname;
const sw = readFileSync(join(root, 'sw.js'), 'utf8');
const files = [...sw.match(/const FILES = \[([\s\S]*?)\];/)[1].matchAll(/'([^']+)'/g)].map((m) => m[1]);

function listFiles(dir, ext) {
  return readdirSync(join(root, dir), { withFileTypes: true }).flatMap((d) =>
    d.isDirectory() ? listFiles(`${dir}/${d.name}`, ext) : d.name.endsWith(ext) ? [`${dir}/${d.name}`] : []);
}

test('アプリのファイルがすべて sw.js の FILES に入っている', () => {
  const needed = ['./', 'index.html', 'styles.css', 'manifest.webmanifest', ...listFiles('src', '.js'), ...listFiles('icons', '.png')];
  const missing = needed.filter((f) => !files.includes(f));
  assert.deepEqual(missing, [], `sw.js の FILES に足してください：${missing.join(', ')}`);
});

test('FILES に書いたファイルが実際にある（無いとインストールに失敗する）', () => {
  // macOS は大文字・小文字を区別しないが GitHub Pages は区別するので、実際のファイル名と完全一致で比べる
  const actual = new Set(['index.html', 'styles.css', 'manifest.webmanifest', ...listFiles('src', '.js'), ...listFiles('icons', '.png')]
    .filter((f) => existsSync(join(root, f))));
  const absent = files.filter((f) => f !== './' && !actual.has(f));
  assert.deepEqual(absent, []);
});

test('VERSION は整数', () => {
  assert.match(sw, /^const VERSION = \d+;$/m);
});
