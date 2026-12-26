import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync} from 'node:fs';
import {dirname, join, resolve} from 'node:path';
import {inspect} from './change-checklist.mjs';

test('distinguishes missing, local, staged and committed markers without changing the index', t => {
  const qa = resolve('.qa');
  mkdirSync(qa, {recursive:true});
  const root = mkdtempSync(join(qa, 'checklist test-'));
  t.after(() => {
    assert.equal(dirname(root), qa);
    rmSync(root, {recursive:true, force:true});
  });
  const git = (...args) => execFileSync('git', ['-c', 'user.name=Fixture', '-c',
    'user.email=fixture@example.test', '-c', 'commit.gpgsign=false', ...args], {cwd:root});
  git('init', '-q', '-b', 'main');
  git('config', 'core.autocrlf', 'false');
  const write = name => writeFileSync(join(root, name), 'first second\n');
  for (const name of ['complete', 'edited', 'removed', 'partial']) write(name);
  git('add', 'complete', 'edited', 'removed', 'partial');
  git('commit', '-qm', 'fixture');
  write('staged');
  git('add', 'staged');
  write('untracked');
  writeFileSync(join(root, 'edited'), 'first second third\n');
  writeFileSync(join(root, 'partial'), 'first\n');
  unlinkSync(join(root, 'removed'));

  const index = join(root, '.git', 'index');
  const before = readFileSync(index);
  const expected = {
    complete:'已提交', edited:'另有改动', removed:'本地缺失', partial:'本地缺失',
    staged:'仅本地', untracked:'仅本地', absent:'待核对',
  };
  const rules = Object.fromEntries(Object.keys(expected).map(name => [name, [[name,'first','second']]]));
  const {items} = inspect(root, rules);
  assert.deepEqual(readFileSync(index), before);
  for (const {name, status, files} of items) {
    assert.equal(status, expected[name], name);
    assert.deepEqual(files, name === 'complete' ? [] : [name]);
  }
});
