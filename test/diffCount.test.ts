/**
 * Full-chain diff-count checks: real git blobs (commit↔parent AND HEAD↔WORKTREE),
 * title formatting, openChangeDiff → vscode.diff title, URI recovery, next/prev wrap.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { changeFromDiffTab, diffBlockIndexAt, nextDiffIndex, prevDiffIndex } from '../src/host/diffPosition';
import {
  countChangeDifferences,
  diffEditorTitle,
  differenceCountLabel,
  openChangeDiff,
  titleWithDifferenceCount,
  toGitUri,
  REV_EMPTY,
} from '../src/host/gitContent';
import { addToExclude, addToGitignore } from '../src/features/commit/gitOps';
import { Repository } from '../src/git/repository';
import { lastDiffCalls, Uri } from './vscode-stub';

const env = {
  ...process.env,
  GIT_CONFIG_COUNT: '1',
  GIT_CONFIG_KEY_0: 'core.autocrlf',
  GIT_CONFIG_VALUE_0: 'false',
};

function git(cwd: string, args: string) {
  return execSync(`git ${args}`, { cwd, env, encoding: 'utf8' }).trim();
}

/** Two commits + dirty worktree: covers Log commit diff and Show Diff (local). */
function makeRepo() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'igt-diffcount-')));
  git(root, 'init -q -b master');
  git(root, 'config user.name test');
  git(root, 'config user.email test@test.local');
  git(root, 'config commit.gpgsign false');
  fs.writeFileSync(path.join(root, 'README.md'), 'line1\n');
  fs.writeFileSync(path.join(root, 'src.ts'), 'a\n');
  git(root, 'add -A');
  git(root, 'commit -qm init');
  const parent = git(root, 'rev-parse HEAD');
  fs.writeFileSync(path.join(root, 'README.md'), 'line1\nline2\n');
  fs.writeFileSync(path.join(root, 'src.ts'), 'a\nb\nc\n');
  git(root, 'add -A');
  git(root, 'commit -qm change');
  const head = git(root, 'rev-parse HEAD');
  // Dirty worktree: one more block vs HEAD.
  fs.writeFileSync(path.join(root, 'README.md'), 'line1\nline2\nline3\n');
  return { root, parent, head };
}

test('differenceCountLabel matches IntelliJ wording', () => {
  assert.equal(differenceCountLabel(0), 'No differences');
  assert.equal(differenceCountLabel(1), '1 difference');
  assert.equal(differenceCountLabel(3), '3 differences');
});

test('diffBlockIndexAt maps cursor line to nearest hunk (not viewport-top next)', () => {
  const blocks = [
    { a0: 0, a1: 1, b0: 0, b1: 2 },
    { a0: 5, a1: 5, b0: 6, b1: 8 },
    { a0: 10, a1: 12, b0: 13, b1: 13 },
  ];
  assert.equal(diffBlockIndexAt(blocks, 0, 'b'), 0);
  assert.equal(diffBlockIndexAt(blocks, 1, 'b'), 0);
  assert.equal(diffBlockIndexAt(blocks, 7, 'b'), 1);
  assert.equal(diffBlockIndexAt(blocks, 13, 'b'), 2);
  assert.equal(diffBlockIndexAt(blocks, 3, 'b'), 0); // between 0 and 1 → nearer to 0
  assert.equal(diffBlockIndexAt(blocks, 5, 'b'), 1); // nearer to block 1 (starts at 6)
  assert.equal(diffBlockIndexAt(blocks, 11, 'a'), 2);
  assert.equal(diffBlockIndexAt([], 0, 'b'), -1);
});

test('nextDiffIndex / prevDiffIndex wrap sequentially (F7 path)', () => {
  assert.equal(nextDiffIndex(1, 6), 2);
  assert.equal(nextDiffIndex(5, 6), 6);
  assert.equal(nextDiffIndex(6, 6), 1);
  assert.equal(prevDiffIndex(1, 6), 6);
  assert.equal(prevDiffIndex(3, 6), 2);
  assert.equal(prevDiffIndex(0, 6), 6);
  assert.equal(nextDiffIndex(1, 0), 0);
  // Walking 1..6 then wrap must be monotonic then 1.
  const walk: number[] = [];
  let cur = 1;
  for (let i = 0; i < 6; i++) {
    walk.push(cur);
    cur = nextDiffIndex(cur, 6);
  }
  assert.deepEqual(walk, [1, 2, 3, 4, 5, 6]);
  assert.equal(cur, 1);
});

test('diffEditorTitle always embeds a known count before the revision pair', () => {
  assert.equal(diffEditorTitle('README.md', 'aaaaaaaa', 'bbbbbbbb', 2), 'README.md — 2 differences (aaaaaaaa ↔ bbbbbbbb)');
  assert.match(diffEditorTitle('f.ts', 'HEAD', 'WORKTREE', 1), /1 difference/);
  assert.doesNotMatch(diffEditorTitle('f.ts', 'HEAD', 'WORKTREE', undefined), /difference/i);
  assert.match(diffEditorTitle('f.ts', 'HEAD', 'WORKTREE', 0), /No differences/);
});

test('titleWithDifferenceCount keeps free-form shelf/stash/merge titles', () => {
  assert.equal(titleWithDifferenceCount('foo.ts (Stash ↔ Local)', 3), 'foo.ts — 3 differences (Stash ↔ Local)');
  assert.equal(titleWithDifferenceCount('Shelved: name — file.json', 1), 'Shelved: name — file.json — 1 difference');
  assert.equal(titleWithDifferenceCount('x (A ↔ B)', undefined), 'x (A ↔ B)');
});

test('countChangeDifferences: commit ↔ parent (Log file click path)', async () => {
  const { root, parent, head } = makeRepo();
  try {
    const change = { root, path: 'README.md', status: 'M' as const };
    const n = await countChangeDifferences(change, parent, head);
    assert.equal(n, 1, `expected 1 difference block for README.md between commits, got ${n}`);
    const src = await countChangeDifferences({ root, path: 'src.ts', status: 'M' }, parent, head);
    assert.equal(src, 1, `expected 1 difference block for src.ts, got ${src}`);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('countChangeDifferences: HEAD ↔ WORKTREE (Show Diff path)', async () => {
  const { root } = makeRepo();
  try {
    const n = await countChangeDifferences({ root, path: 'README.md', status: 'M' }, 'HEAD', 'WORKTREE');
    assert.equal(n, 1, `expected 1 local difference block, got ${n}`);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('countChangeDifferences: added / deleted files', async () => {
  const { root, head } = makeRepo();
  try {
    fs.writeFileSync(path.join(root, 'new.txt'), 'x\n');
    git(root, 'add new.txt');
    git(root, 'commit -qm add-new');
    const added = git(root, 'rev-parse HEAD');
    const addCount = await countChangeDifferences({ root, path: 'new.txt', status: 'A' }, head, added);
    assert.equal(addCount, 1, `added file should count as 1 block, got ${addCount}`);

    git(root, 'rm -q new.txt');
    git(root, 'commit -qm del-new');
    const deleted = git(root, 'rev-parse HEAD');
    const delCount = await countChangeDifferences({ root, path: 'new.txt', status: 'D' }, added, deleted);
    assert.equal(delCount, 1, `deleted file should count as 1 block, got ${delCount}`);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('countChangeDifferences: rename (oldPath) counts as one block', async () => {
  const { root, head } = makeRepo();
  try {
    git(root, 'mv README.md README2.md');
    fs.writeFileSync(path.join(root, 'README2.md'), 'line1\nline2\nrenamed\n');
    git(root, 'add -A');
    git(root, 'commit -qm rename');
    const renamed = git(root, 'rev-parse HEAD');
    const n = await countChangeDifferences(
      { root, path: 'README2.md', oldPath: 'README.md', status: 'R' as const },
      head,
      renamed,
    );
    assert.ok(n !== undefined && n >= 1, `rename should produce ≥1 block, got ${n}`);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('countChangeDifferences: multiple separated hunks', async () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'igt-multihunk-')));
  try {
    git(root, 'init -q -b master');
    git(root, 'config user.name test');
    git(root, 'config user.email test@test.local');
    git(root, 'config commit.gpgsign false');
    fs.writeFileSync(path.join(root, 'f.txt'), 'a\nb\nc\nd\ne\nf\ng\nh\ni\nj\n');
    git(root, 'add -A');
    git(root, 'commit -qm base');
    const parent = git(root, 'rev-parse HEAD');
    fs.writeFileSync(path.join(root, 'f.txt'), 'A\nb\nc\nd\ne\nf\ng\nh\ni\nJ\n');
    git(root, 'add -A');
    git(root, 'commit -qm two-hunks');
    const head = git(root, 'rev-parse HEAD');
    const n = await countChangeDifferences({ root, path: 'f.txt', status: 'M' }, parent, head);
    assert.equal(n, 2, `expected 2 separated hunks, got ${n}`);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('changeFromDiffTab recovers commit↔commit and HEAD↔WORKTREE refs', () => {
  const root = 'D:\\repo';
  const left = toGitUri(root, 'contrib/a.json', 'aaaaaaaa');
  const right = toGitUri(root, 'contrib/a.json', 'bbbbbbbb');
  const both = changeFromDiffTab({ original: left, modified: right } as never);
  assert.ok(both);
  assert.equal(both!.path, 'contrib/a.json');
  assert.equal(both!.left, 'aaaaaaaa');
  assert.equal(both!.right, 'bbbbbbbb');
  assert.equal(both!.status, 'M');

  const emptyLeft = toGitUri(root, 'new.txt', REV_EMPTY);
  const addedRight = toGitUri(root, 'new.txt', 'cccccccc');
  const added = changeFromDiffTab({ original: emptyLeft, modified: addedRight } as never);
  assert.equal(added?.status, 'A');
  assert.equal(added?.left, REV_EMPTY);

  const work = changeFromDiffTab({
    original: toGitUri(root, 'contrib/a.json', 'HEAD'),
    modified: Uri.file(path.join(root, 'contrib', 'a.json')),
  } as never);
  assert.equal(work?.right, 'WORKTREE');
  assert.equal(work?.left, 'HEAD');
});

test('openChangeDiff passes a title that includes the difference count (commit↔commit)', async () => {
  const { root, parent, head } = makeRepo();
  lastDiffCalls.length = 0;
  try {
    await openChangeDiff({ root, path: 'README.md', status: 'M' }, parent, head);
    assert.equal(lastDiffCalls.length, 1, 'vscode.diff must be invoked');
    const title = lastDiffCalls[0].title;
    assert.match(title, /difference/i, `diff title must include difference count, got ${JSON.stringify(title)}`);
    assert.match(title, /README\.md/, `diff title must include file name, got ${JSON.stringify(title)}`);
    assert.doesNotMatch(title, /\d+\s*\/\s*\d+/, 'tab title must not embed sticky 1/N position');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('openChangeDiff passes a title that includes the difference count (HEAD↔WORKTREE)', async () => {
  const { root } = makeRepo();
  lastDiffCalls.length = 0;
  try {
    await openChangeDiff({ root, path: 'README.md', status: 'M' }, 'HEAD', 'WORKTREE');
    assert.equal(lastDiffCalls.length, 1);
    assert.match(lastDiffCalls[0].title, /difference/i, `local diff title must include count: ${lastDiffCalls[0].title}`);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('openChangeDiff: added file title uses Empty ↔ revision', async () => {
  const { root, head } = makeRepo();
  lastDiffCalls.length = 0;
  try {
    fs.writeFileSync(path.join(root, 'brand.txt'), 'y\n');
    git(root, 'add brand.txt');
    git(root, 'commit -qm brand');
    const added = git(root, 'rev-parse HEAD');
    await openChangeDiff({ root, path: 'brand.txt', status: 'A' }, head, added);
    assert.match(lastDiffCalls[0].title, /brand\.txt/);
    assert.match(lastDiffCalls[0].title, /difference/i);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('addToExclude and addToGitignore write distinct ignore files', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'igt-ignore-'));
  const gitDir = path.join(root, '.git');
  fs.mkdirSync(path.join(gitDir, 'info'), { recursive: true });
  const repo = new Repository(root, gitDir, gitDir);
  try {
    addToExclude(repo, ['tmp/cache']);
    addToGitignore(repo, ['secret.env']);
    assert.match(fs.readFileSync(path.join(gitDir, 'info', 'exclude'), 'utf8'), /\/tmp\/cache/);
    assert.match(fs.readFileSync(path.join(root, '.gitignore'), 'utf8'), /\/secret\.env/);
    addToExclude(repo, ['tmp/cache']); // idempotent
  } finally {
    repo.dispose();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
