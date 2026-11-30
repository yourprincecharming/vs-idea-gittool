/** Log branches-pane: New Worktree after Merge (IDEA order) + createWorktree from a branch ref. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import { execSync } from 'node:child_process';
import { createWorktree, listWorktrees } from '../src/features/ops/engine';
import { Repository } from '../src/git/repository';

const env = { ...process.env, GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'core.autocrlf', GIT_CONFIG_VALUE_0: 'false' };

test('log refActions: New Worktree after Merge and before Pull; host routes newWorktree', () => {
  const src = fs.readFileSync(path.join(process.cwd(), 'src/webview/log/menus.ts'), 'utf8');
  const block = src.slice(src.indexOf('const entries: MenuEntry[] = ['));
  const mergeIdx = block.indexOf("Merge '{0}' into '{1}'");
  const wtIdx = block.indexOf("New Worktree from '{0}'…");
  const pullIdx = block.indexOf("Pull into '{0}' Using Rebase");
  assert.ok(mergeIdx >= 0 && wtIdx > mergeIdx && pullIdx > wtIdx);
  const host = fs.readFileSync(path.join(process.cwd(), 'src/features/log/logTab.ts'), 'utf8');
  assert.match(host, /id === 'newWorktree'/);
  assert.match(host, /ideagittool\.worktrees\.create/);
});

test('createWorktree from branch ref (Log New Worktree action)', async () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'igt-log-wt-')));
  const sh = (c: string) => execSync(c, { cwd: dir, env, stdio: 'pipe' }).toString();
  sh('git init -q -b master && git config user.name t && git config user.email t@e.st && git config commit.gpgsign false');
  fs.writeFileSync(path.join(dir, 'a.txt'), 'a\n');
  sh('git add -A && git commit -qm init');
  sh('git checkout -qb feature');
  fs.writeFileSync(path.join(dir, 'a.txt'), 'f\n');
  sh('git commit -qam feature && git checkout -q master');
  const repo = new Repository(dir, path.join(dir, '.git'), path.join(dir, '.git'));
  await repo.refresh();
  const target = path.join(os.tmpdir(), `igt-wt-${Date.now()}`);
  try {
    assert.equal((await createWorktree(repo, { path: target, ref: 'feature' })).kind, 'success');
    assert.ok((await listWorktrees(repo)).some(w => path.resolve(w.path) === path.resolve(target)));
  } finally {
    repo.dispose();
    try {
      execSync(`git -C "${dir}" worktree remove --force "${target}"`, { env, stdio: 'ignore' });
    } catch {
      fs.rmSync(target, { recursive: true, force: true });
    }
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
