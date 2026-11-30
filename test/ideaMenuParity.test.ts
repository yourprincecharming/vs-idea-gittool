/**
 * IDEA Project Git menu parity: contribution wiring, titles, and the few ops unique to this change
 * (exclude / Show Current Revision). Broader git flows stay in commit/ops tests.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { execSync } from 'node:child_process';
import { Repository } from '../src/git/repository';
import { addToExclude } from '../src/features/commit/gitOps';
import { initWebviewHost } from '../src/host/webviewHost';
import { fileActions, mainMenuItems, quickListItems } from '../src/features/ops/mainMenu';

initWebviewHost({ extensionUri: { fsPath: process.cwd() } } as never);

const env = { ...process.env, GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'core.autocrlf', GIT_CONFIG_VALUE_0: 'false' };

function pkg() {
  return JSON.parse(fs.readFileSync(path.join(process.cwd(), 'package.json'), 'utf8'));
}

function makeRepo() {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'igt-idea-parity-')));
  const sh = (c: string) => execSync(c, { cwd: dir, env, stdio: 'pipe' }).toString();
  sh('git init -q -b master && git config user.name tester && git config user.email t@e.st && git config commit.gpgsign false');
  fs.writeFileSync(path.join(dir, 'tracked.txt'), 'line1\n');
  sh('git add -A && git commit -qm init');
  const repo = new Repository(dir, path.join(dir, '.git'), path.join(dir, '.git'));
  return { dir, repo };
}

test('contrib: Git file submenu lists IDEA groups in order', () => {
  const menu = pkg().contributes.menus['ideagittool.git.file'] as { command: string; group: string }[];
  const byGroup = (g: string) => menu.filter(m => m.group.startsWith(g)).map(m => m.command);
  const hasInOrder = (got: string[], want: string[]) => {
    const idx = want.map(w => got.indexOf(w));
    assert.ok(idx.every(i => i >= 0), `missing: ${want.filter((_, i) => idx[i] < 0).join(', ')}`);
    for (let i = 1; i < idx.length; i++) assert.ok(idx[i] > idx[i - 1], `${want[i]} should follow ${want[i - 1]}`);
  };
  hasInOrder(byGroup('1_file'), ['ideagittool.commit', 'ideagittool.addToVcs', 'ideagittool.addToExclude']);
  hasInOrder(byGroup('2_diff'), [
    'ideagittool.showLocalDiff',
    'ideagittool.compareWithRevision',
    'ideagittool.compareWithBranch',
    'ideagittool.showFileHistory',
    'ideagittool.showCurrentRevision',
  ]);
  hasInOrder(byGroup('3_rollback'), ['ideagittool.rollback', 'ideagittool.shelve']);
  hasInOrder(byGroup('4_remote'), ['ideagittool.push', 'ideagittool.pull', 'ideagittool.fetch']);
  hasInOrder(byGroup('5_merge'), ['ideagittool.merge', 'ideagittool.rebase']);
  hasInOrder(byGroup('6_branch'), ['ideagittool.branches', 'ideagittool.createBranch', 'ideagittool.createTag', 'ideagittool.resetHead']);
  hasInOrder(byGroup('7_stash'), ['ideagittool.stash', 'ideagittool.unstash']);
  hasInOrder(byGroup('8_remotes'), ['ideagittool.remotes', 'ideagittool.clone']);
});

test('contrib: folder when-clauses and submenu hosts', () => {
  const menus = pkg().contributes.menus;
  const fileMenu = menus['ideagittool.git.file'] as { command: string; when?: string }[];
  assert.equal(fileMenu.find(m => m.command === 'ideagittool.showLocalDiff')!.when, '!explorerResourceIsFolder');
  assert.equal(fileMenu.find(m => m.command === 'ideagittool.showCurrentRevision')!.when, '!explorerResourceIsFolder');
  assert.equal(fileMenu.find(m => m.command === 'ideagittool.resolveConflicts')!.when, 'ideagittool.hasConflicts');
  for (const loc of ['explorer/context', 'editor/context', 'editor/title/context']) {
    assert.ok(menus[loc].some((m: { submenu?: string }) => m.submenu === 'ideagittool.git.file'), loc);
  }
  const ids = new Set((pkg().contributes.commands as { command: string }[]).map(c => c.command));
  for (const m of fileMenu) assert.ok(ids.has(m.command), m.command);
});

test('nls + Ctrl+D + Current File / main menu labels', () => {
  const en = JSON.parse(fs.readFileSync('package.nls.json', 'utf8'));
  const zh = JSON.parse(fs.readFileSync('package.nls.zh-cn.json', 'utf8'));
  assert.equal(en['command.addToVcs.title'], 'Add');
  assert.equal(en['command.showLocalDiff.title'], 'Show Diff');
  assert.equal(en['command.addToExclude.title'], '.git/info/exclude');
  assert.equal(en['command.showCurrentRevision.title'], 'Show Current Revision');
  assert.equal(zh['command.showLocalDiff.title'], '显示差异');
  assert.equal(zh['command.showCurrentRevision.title'], '显示当前修订');

  const kb = (pkg().contributes.keybindings as { command: string; key: string; when?: string }[]).find(
    k => k.command === 'ideagittool.showLocalDiff' && k.key === 'ctrl+d',
  );
  assert.ok(kb && /filesExplorerFocus/.test(kb.when ?? '') && /ideagittool\.commit/.test(kb.when ?? ''));

  const labels = (items: { label: string; children?: () => { label: string }[] }[]) => items.map(i => i.label);
  const flat = (items: { label: string; children?: () => { label: string }[] }[]) =>
    items.flatMap(i => (i.children ? [i.label, ...labels(i.children())] : [i.label]));
  assert.ok(labels(fileActions()).includes('Show Diff'));
  assert.ok(labels(fileActions()).includes('.git/info/exclude'));
  assert.ok(labels(fileActions()).includes('Show Current Revision'));
  assert.ok(labels(quickListItems(undefined)).includes('Show Diff'));
  const main = flat(mainMenuItems(undefined));
  for (const need of ['Push…', 'Pull…', 'Fetch', 'Merge…', 'Rebase…', 'Branches…', 'Stash Changes…', 'Manage Remotes…', 'Clone…']) {
    assert.ok(main.includes(need), need);
  }
});

test('.git/info/exclude hides untracked path', async () => {
  const { dir, repo } = makeRepo();
  fs.writeFileSync(path.join(dir, 'noise.log'), 'x\n');
  await repo.refresh();
  assert.ok(repo.status.unversioned.some(c => c.path === 'noise.log'));
  addToExclude(repo, ['noise.log']);
  assert.match(fs.readFileSync(path.join(dir, '.git', 'info', 'exclude'), 'utf8'), /\/noise\.log/);
  await repo.refresh();
  assert.ok(!repo.status.unversioned.some(c => c.path === 'noise.log'));
  repo.dispose();
});

test('Show Current Revision: HEAD blob differs from dirty worktree', async () => {
  const { dir, repo } = makeRepo();
  fs.writeFileSync(path.join(dir, 'tracked.txt'), 'dirty\n');
  const head = (await repo.show('HEAD', 'tracked.txt')).toString('utf8').replace(/\r\n/g, '\n');
  assert.equal(head, 'line1\n');
  assert.notEqual(fs.readFileSync(path.join(dir, 'tracked.txt'), 'utf8').replace(/\r\n/g, '\n'), head);
  assert.notEqual((await repo.exec(['cat-file', '-e', 'HEAD:only-local.txt'], { allowFailure: true, quiet: true })).exitCode, 0);
  repo.dispose();
});
