import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { differenceCountLabel } from '../src/host/gitContent';
import { addToExclude, addToGitignore } from '../src/features/commit/gitOps';
import { Repository } from '../src/git/repository';

test('differenceCountLabel matches IntelliJ wording', () => {
  assert.equal(differenceCountLabel(0), 'No differences');
  assert.equal(differenceCountLabel(1), '1 difference');
  assert.equal(differenceCountLabel(3), '3 differences');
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
