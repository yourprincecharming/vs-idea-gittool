/**
 * Windows-friendly E2E: verifies IDEA Git menu commands and the full diff-count chain
 * (Show Diff local + Log commit file open). Difference count in the tab title is REQUIRED.
 *
 *   $env:VSCODE_EXECUTABLE_PATH='D:\Microsoft VS Code\Code.exe'
 *   $env:E2E_THEME='none'
 *   node scripts/e2e.mjs test/e2e-idea-parity.mjs
 */
import { execSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

const env = {
  ...process.env,
  GIT_CONFIG_COUNT: '1',
  GIT_CONFIG_KEY_0: 'core.autocrlf',
  GIT_CONFIG_VALUE_0: 'false',
};

function check(cond, message) {
  if (!cond) throw new Error(message);
  console.log('OK:', message);
}

function git(cwd, args) {
  return execSync(`git ${args}`, { cwd, env, encoding: 'utf8' }).trim();
}

export function createWorkspace() {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'igt-e2e-idea-')));
  git(dir, 'init -q -b master');
  git(dir, 'config user.name e2e');
  git(dir, 'config user.email e2e@test.local');
  git(dir, 'config commit.gpgsign false');
  fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'README.md'), 'readme\n');
  fs.writeFileSync(path.join(dir, 'src', 'file1.ts'), 'console.log(0)\n');
  git(dir, 'add -A');
  git(dir, 'commit -qm init');
  // Second commit touches only README.md so Log → Show Diff uses openChangeDiff (single file).
  fs.writeFileSync(path.join(dir, 'README.md'), 'readme\nrelease notes\n');
  git(dir, 'add -A');
  git(dir, 'commit -qm "Release notes"');
  // Dirty worktree for Show Diff (HEAD↔Local).
  fs.writeFileSync(path.join(dir, 'README.md'), 'readme\nrelease notes\nlocal edit\n');
  fs.writeFileSync(path.join(dir, 'notes.txt'), 'untracked\n');
  return dir;
}

export const settings = {
  'ideagittool.log.openOnStartup': true,
  'ideagittool.intellijShortcuts': true,
};

export const theme = 'none';

async function openFile(window, sleep, name) {
  await window.click('.part.statusbar', { position: { x: 400, y: 8 } }).catch(() => undefined);
  await sleep(200);
  await window.keyboard.press(process.platform === 'darwin' ? 'Meta+P' : 'Control+P');
  await sleep(700);
  await window.keyboard.type(name);
  await sleep(700);
  await window.keyboard.press('Enter');
  await sleep(1500);
}

async function palette(window, sleep, title) {
  for (let attempt = 0; attempt < 6; attempt++) {
    await window.click('.part.statusbar', { position: { x: 400, y: 8 } }).catch(() => undefined);
    await sleep(300);
    await window.keyboard.press('F1');
    await sleep(600);
    const input = '.quick-input-widget .quick-input-box input';
    if (!(await window.isVisible(input))) continue;
    await window.fill(input, '>' + title);
    await sleep(800);
    if (!(await window.isVisible(input))) continue;
    await window.keyboard.press('Enter');
    await sleep(1500);
    return;
  }
  throw new Error(`cannot open command palette for ${title}`);
}

async function assertCommandExists(window, sleep, query, needle) {
  await window.click('.part.statusbar', { position: { x: 400, y: 8 } }).catch(() => undefined);
  await sleep(200);
  await window.keyboard.press('F1');
  await sleep(500);
  const input = '.quick-input-widget .quick-input-box input';
  check(await window.isVisible(input), `palette opens for lookup: ${query}`);
  await window.fill(input, '>' + query);
  await sleep(1000);
  const rows = await window.locator('.quick-input-widget .monaco-list-row').allTextContents();
  const n = (needle ?? query).toLowerCase();
  const hit = rows.some(t => t.toLowerCase().includes(n));
  check(hit, `command listed: ${query} (rows=${JSON.stringify(rows.slice(0, 8))})`);
  await window.keyboard.press('Escape');
  await sleep(400);
}

async function tabTitles(window) {
  // Prefer aria-label — it keeps the full preferredName (incl. "N differences").
  const fromAria = (await window
    .$$eval('.tabs-container .tab', els => els.map(e => (e.getAttribute('aria-label') ?? '').replace(/, preview$/, '').trim()).filter(Boolean))
    .catch(() => []));
  if (fromAria.length) return fromAria;
  const sels = ['.tabs-container .tab .label-name', '.tabs-container .tab .tab-label', '.tabs-container .tab'];
  for (const s of sels) {
    const texts = (await window.locator(s).allTextContents().catch(() => [])).map(t => t.trim()).filter(Boolean);
    if (texts.length) return texts;
  }
  return [];
}

/** Hard-require a tab whose title includes both the file name and a difference count/position. */
async function assertDiffCountInTab(window, sleep, fileNeedle, label) {
  let tabs = [];
  for (let i = 0; i < 12; i++) {
    await sleep(500);
    tabs = await tabTitles(window);
    const hit = tabs.find(t => new RegExp(fileNeedle, 'i').test(t) && (/\d+\s*\/\s*\d+/.test(t) || /difference/i.test(t)));
    if (hit) {
      check(true, `${label}: diff tab shows difference count/position (${hit})`);
      return hit;
    }
  }
  throw new Error(`${label}: expected a tab with "${fileNeedle}" AND (N/M or difference), got ${JSON.stringify(tabs)}`);
}

async function assertDiffCountInStatusBar(window, label) {
  const status = await window.locator('.part.statusbar').innerText().catch(() => '');
  // Live position from IdeaGitTool status item (e.g. "IdeaGit 1/6").
  check(/IdeaGit\s+\d+\s*\/\s*\d+/i.test(status) || /\d+\s*\/\s*\d+/i.test(status), `${label}: status bar shows IdeaGit c/t (status=${JSON.stringify(status.slice(0, 200))})`);
}

async function findLogFrame(window, sleep) {
  for (let i = 0; i < 40; i++) {
    for (const f of window.frames()) {
      if (await f.$('.log-row').catch(() => null)) return f;
    }
    await sleep(250);
  }
  throw new Error('log webview with .log-row not found');
}

export async function run({ window, shot, sleep, workspace }) {
  await sleep(5000);
  await shot('idea-parity-start');

  // Wait for startup log (needed for commit↔parent path).
  const log = await findLogFrame(window, sleep);
  check(true, 'startup log available');

  // Editor-dependent commands need an open file first.
  await openFile(window, sleep, 'README.md');
  await shot('idea-parity-file-open');

  // 1) Command palette: IDEA Project-Git entries must be discoverable.
  const commands = [
    ['IdeaGitTool: Show Diff', 'show diff'],
    ['IdeaGitTool: Show Current Revision', 'show current revision'],
    ['IdeaGitTool: Add', 'add'],
    ['IdeaGitTool: .git/info/exclude', '.git/info/exclude'],
    ['IdeaGitTool: Push', 'push'],
    ['IdeaGitTool: Pull', 'pull'],
    ['IdeaGitTool: Fetch', 'fetch'],
    ['IdeaGitTool: Merge', 'merge'],
    ['IdeaGitTool: Rebase', 'rebase'],
    ['IdeaGitTool: Branches', 'branches'],
    ['IdeaGitTool: New Branch', 'new branch'],
    ['IdeaGitTool: New Tag', 'new tag'],
    ['IdeaGitTool: Reset HEAD', 'reset head'],
    ['IdeaGitTool: Stash Changes', 'stash changes'],
    ['IdeaGitTool: Unstash Changes', 'unstash changes'],
    ['IdeaGitTool: Manage Remotes', 'manage remotes'],
    ['IdeaGitTool: Clone', 'clone'],
    ['IdeaGitTool: Rollback', 'rollback'],
    ['IdeaGitTool: Show History', 'show history'],
    ['IdeaGitTool: Compare with Revision', 'compare with revision'],
    ['IdeaGitTool: Compare with Branch or Tag', 'compare with branch'],
  ];
  for (const [q, n] of commands) await assertCommandExists(window, sleep, q, n);
  await shot('idea-parity-commands');

  // 2) Show Diff (HEAD↔WORKTREE) — tab title AND status bar MUST include difference count.
  await openFile(window, sleep, 'README.md');
  await palette(window, sleep, 'IdeaGitTool: Show Diff');
  await assertDiffCountInTab(window, sleep, 'README', 'Show Diff (local)');
  await assertDiffCountInStatusBar(window, 'Show Diff (local)');
  await shot('idea-parity-diff-local');

  // 3) Log → select commit → open file diff (commit↔parent, both git URIs) — the path that previously shipped without a count.
  await window.click('.part.statusbar', { position: { x: 400, y: 8 } }).catch(() => undefined);
  await sleep(200);
  // Focus the log tab if needed.
  const logTab = window.locator('.tabs-container .tab').filter({ hasText: /Log|Git/i }).first();
  if (await logTab.count().catch(() => 0)) {
    await logTab.click().catch(() => undefined);
    await sleep(800);
  }
  const logFrame = await findLogFrame(window, sleep);
  const releaseRow = logFrame.locator('.log-row').filter({ hasText: /Release notes/i }).first();
  check(await releaseRow.count().catch(() => 0), 'Release notes commit visible in log');
  await releaseRow.click();
  await sleep(1500);
  // Single-file commit: right-panel Show Diff → openChangeDiff (commit↔parent, both git URIs).
  const readmeChange = logFrame.locator('.tree-row').filter({ hasText: /README\.md/i }).first();
  check(await readmeChange.count().catch(() => 0), 'README.md listed in commit changes');
  const showDiffBtn = logFrame.locator('.action-button[aria-label="Show Diff"]').first();
  check(await showDiffBtn.count().catch(() => 0), 'Show Diff button in changes toolbar');
  await showDiffBtn.click({ force: true });
  await assertDiffCountInTab(window, sleep, 'README', 'Log commit file diff');
  await assertDiffCountInStatusBar(window, 'Log commit file diff');
  await shot('idea-parity-diff-log');

  // 4) Show Current Revision.
  await openFile(window, sleep, 'README.md');
  await palette(window, sleep, 'IdeaGitTool: Show Current Revision');
  await sleep(2000);
  const tabs2 = await tabTitles(window);
  check(tabs2.some(t => /README/i.test(t)), `Show Current Revision opened README (tabs=${JSON.stringify(tabs2)})`);
  await shot('idea-parity-current-revision');

  // 5) .git/info/exclude for notes.txt
  await openFile(window, sleep, 'notes.txt');
  await palette(window, sleep, 'IdeaGitTool: .git/info/exclude');
  await sleep(2000);
  const excludePath = path.join(workspace, '.git', 'info', 'exclude');
  check(fs.existsSync(excludePath), 'exclude file created');
  const exclude = fs.readFileSync(excludePath, 'utf8');
  check(/notes\.txt/.test(exclude), `.git/info/exclude contains notes.txt (${JSON.stringify(exclude)})`);

  // 6) Branches tab
  await palette(window, sleep, 'IdeaGitTool: Branches');
  await sleep(3000);
  let branchesOk = false;
  for (const f of window.frames()) {
    const t = await f.textContent('body').catch(() => '');
    if (t && /Branches|Update Project|New Branch|Search for branches/i.test(t)) {
      branchesOk = true;
      break;
    }
  }
  check(branchesOk, 'Branches tab / popup content visible');
  await shot('idea-parity-branches');

  // 7) Stash dialog
  await palette(window, sleep, 'IdeaGitTool: Stash Changes');
  await sleep(2500);
  let stashOk = false;
  for (const f of window.frames()) {
    if (await f.$('.dialog-title:has-text("Stash")').catch(() => null)) stashOk = true;
  }
  check(stashOk, 'Stash Changes dialog opened');
  console.log('IDEA parity E2E finished');
  await shot('idea-parity-done').catch(() => undefined);
  for (const f of window.frames()) {
    await f.click('.dialog-buttons .btn:has-text("Cancel"), .dialog-buttons .btn:has-text("Close")').catch(() => undefined);
  }
  await window.keyboard.press('Escape').catch(() => undefined);
}
