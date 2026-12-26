// Read-only handoff check. These markers locate code for review, not proof of behavior.
import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {parseArgs} from 'node:util';

const smoke = 'tools/desktop-smoke.mjs';
const quota = 'src/quota-ui.tsx';
const checks = {
  'Skydive 额度': [
    ['src-tauri/src/quota.rs', 'enum SkydiveQuota', 'shared_skydive'],
    ['src-tauri/src/desktop_monitor.rs', 'skydive_measurement', 'skydive_trial_is_scoped_to_the_verified_workspace'],
    [quota, 'Skydive 试用', '共享额度'],
  ],
  '卡片与进度条': [
    ['src/account-row.tsx', 'dials={cardView}'],
    [quota, '<QuotaDial', '<progress'],
    ['src/style.css', '.dial-row', '.quota-line progress'],
    ['tools/observation-test.mjs', '1h 16m'],
  ],
  '悬浮与停用说明': [
    ['src/hints.tsx', 'aria-describedby', 'quota-summary'],
    ['src/hints.css', '.hint-panel'],
    ['src/main.tsx', '<HintLayer'],
    ['src/access-pass.tsx', 'aria-description={switchReason', 'data-hint={switchReason'],
    [smoke, 'captureHint'],
  ],
  '桌面授权与额度任务': [
    ['src/main.tsx', 'refresh_saved_desktop', 'quotaTasks.run'],
    ['src/local-login.tsx', 'monitor_desktop'],
    [smoke, 'refresh_saved_desktop'],
  ],
  '集群与紧凑卡片模拟数据': [
    [smoke, 'row.link.observation', 'window.sampledWeek'],
    ['tools/cluster-smoke.mjs', 'cluster-hint.png'],
  ],
  '共享客户端验收': [
    ['src-tauri/src/updater.rs', 'fn running_build'],
    ['tools/deploy-client.ps1', 'PreviousBuild', 'DeliveryLock'],
    ['tools/dev.ps1', 'Invoke-ClientAcceptance', 'PASS: running executable SHA-256'],
    [smoke, 'running_build', 'expectedBuild', 'WebView must belong to the tested executable'],
  ],
};

function git(root, ...args) {
  return execFileSync('git', ['--no-optional-locks', '-C', root, ...args], {encoding:'utf8'});
}

function readSource(root, file) {
  try { return readFileSync(join(root, file), 'utf8'); }
  catch (error) {
    if (error.code === 'ENOENT') return '';
    throw error;
  }
}

export function inspect(root, groups = checks, blobs = new Map()) {
  const head = git(root, 'rev-parse', 'HEAD').trim();
  const paths = [...new Set(Object.values(groups).flat().map(([file]) => file))];
  const committed = new Map();
  for (const entry of git(root, 'ls-tree', '-z', head, '--', ...paths).split('\0').filter(Boolean)) {
    const [meta, file] = entry.split('\t');
    const [, type, oid] = meta.split(' ');
    if (type !== 'blob') continue;
    if (!blobs.has(oid)) blobs.set(oid, git(root, 'cat-file', 'blob', oid));
    committed.set(file, blobs.get(oid));
  }
  const current = new Map(paths.map(file => [file, readSource(root, file)]));
  const changes = git(root, 'status', '--porcelain=v1', '-z', '--no-renames', '--untracked-files=all', '--', ...paths);
  const dirty = new Set(changes.split('\0').filter(Boolean).map(row => row.slice(3)));
  const items = Object.entries(groups).map(([name, rules]) => {
    const missing = source => rules.filter(([file, ...terms]) =>
      terms.some(term => !source.get(file)?.includes(term))).map(([file]) => file);
    const local = missing(current);
    const saved = missing(committed);
    const pending = rules.map(([file]) => file).filter(file => dirty.has(file));
    const status = local.length ? (saved.length ? '待核对' : '本地缺失')
      : saved.length ? '仅本地' : pending.length ? '另有改动' : '已提交';
    return {name, status, files: [...new Set([...local, ...saved, ...pending])]};
  });
  if (head !== git(root, 'rev-parse', 'HEAD').trim()) throw Error('检查期间 HEAD 已变化，请重试。');
  return {head, items};
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const {values} = parseArgs({options: {all:{type:'boolean'}, check:{type:'boolean'}, details:{type:'boolean'}}});
  const here = git('.', 'rev-parse', '--show-toplevel').trim();
  const roots = values.all ? git(here, 'worktree', 'list', '--porcelain', '-z')
    .split('\0').filter(row => row.startsWith('worktree ')).map(row => row.slice(9)) : [here];
  const blobs = new Map();
  for (const root of roots) {
    const {head, items} = inspect(root, checks, blobs);
    console.log('\n' + root + '  ' + head.slice(0, 12));
    for (const {name, status, files} of items) {
      console.log('  ' + status + '  ' + name);
      if (values.details) for (const file of files) console.log('    ' + file);
      if (values.check && files.length) process.exitCode = 1;
    }
  }
  console.log('\n只核对关键代码和相关文件状态。交接与验收步骤见 docs/CHANGE_CHECKLIST.md。');
}
