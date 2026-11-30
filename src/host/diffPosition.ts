/**
 * Live difference position (c/t) for IdeaGitTool single-file diffs.
 * Status bar + F7/Shift+F7 (and editor/title prev/next). Tab titles stay total-only —
 * VS Code cannot update editor titles dynamically.
 */
import * as path from 'node:path';
import * as vscode from 'vscode';
import { translate } from '../shared/l10n';
import { DiffBlock } from '../shared/lineDiff';
import { Change } from '../shared/types';
import {
  changeDiffBlocks,
  differenceCountLabel,
  fromGitUri,
  GIT_SCHEME,
  REV_EMPTY,
  setDiffOpenHook,
} from './gitContent';

const CACHE_LIMIT = 128;
const OPEN_GRACE_MS = 1500;
const NAV_LOCK_MS = 600;
const POLL_MS = 200;

const diffBlocksByUri = new Map<string, DiffBlock[]>();
let lastDiff: { blocks: DiffBlock[]; left: vscode.Uri; right: vscode.Uri } | undefined;
let openGraceUntil = 0;
let diffStatus: vscode.StatusBarItem | undefined;
let lastLabel = '';
let currentPos = { cur: 0, total: 0 };
let navLockUntil = 0;
let refreshGen = 0;
let diffPosPoll: ReturnType<typeof setInterval> | undefined;
const recoverInflight = new Map<string, Promise<DiffBlock[] | undefined>>();

function uriKeys(uri: vscode.Uri): string[] {
  const keys = [uri.toString()];
  if (uri.scheme === GIT_SCHEME) {
    try {
      const q = fromGitUri(uri);
      const root = path.normalize(q.root).toLowerCase();
      keys.push(`${GIT_SCHEME}:${root}:${q.path}:${q.ref}`, `${GIT_SCHEME}:${q.path}:${q.ref}`);
    } catch {
      /* malformed query */
    }
  } else if (uri.scheme === 'file') {
    keys.push(`file:${path.normalize(uri.fsPath).toLowerCase()}`);
  }
  return keys;
}

function sameUri(a: vscode.Uri, b: vscode.Uri): boolean {
  if (a.toString() === b.toString()) return true;
  const keys = new Set(uriKeys(a));
  return uriKeys(b).some(k => keys.has(k));
}

function rememberDiffBlocks(left: vscode.Uri, right: vscode.Uri, blocks: DiffBlock[]) {
  if (diffBlocksByUri.size > CACHE_LIMIT) diffBlocksByUri.clear();
  for (const u of [left, right]) for (const k of uriKeys(u)) diffBlocksByUri.set(k, blocks);
  lastDiff = { blocks, left, right };
}

function lookupDiffBlocks(uri: vscode.Uri): DiffBlock[] | undefined {
  for (const k of uriKeys(uri)) {
    const b = diffBlocksByUri.get(k);
    if (b) return b;
  }
  return undefined;
}

function blocksForTab(input: vscode.TabInputTextDiff): DiffBlock[] | undefined {
  return (
    lookupDiffBlocks(input.modified) ??
    lookupDiffBlocks(input.original) ??
    (lastDiff &&
    (sameUri(lastDiff.right, input.modified) ||
      sameUri(lastDiff.left, input.original) ||
      sameUri(lastDiff.right, input.original) ||
      sameUri(lastDiff.left, input.modified))
      ? lastDiff.blocks
      : undefined)
  );
}

/** Rebuild change refs from a restored/reopened diff tab. Exported for tests. */
export function changeFromDiffTab(input: vscode.TabInputTextDiff): (Change & { left: string; right: string }) | undefined {
  try {
    const leftGit = input.original.scheme === GIT_SCHEME ? fromGitUri(input.original) : undefined;
    const rightGit = input.modified.scheme === GIT_SCHEME ? fromGitUri(input.modified) : undefined;
    if (leftGit && rightGit) {
      return {
        root: leftGit.root,
        path: rightGit.path,
        oldPath: leftGit.path !== rightGit.path ? leftGit.path : undefined,
        status: leftGit.ref === REV_EMPTY ? 'A' : rightGit.ref === REV_EMPTY ? 'D' : 'M',
        left: leftGit.ref,
        right: rightGit.ref,
      };
    }
    if (leftGit && input.modified.scheme === 'file') {
      const rel = path.relative(leftGit.root, input.modified.fsPath).replace(/\\/g, '/');
      const filePath = !rel || rel.startsWith('..') ? leftGit.path : rel;
      return {
        root: leftGit.root,
        path: filePath,
        oldPath: leftGit.path !== filePath ? leftGit.path : undefined,
        status: leftGit.ref === REV_EMPTY ? 'A' : 'M',
        left: leftGit.ref,
        right: 'WORKTREE',
      };
    }
  } catch {
    /* ignore */
  }
  return undefined;
}

async function ensureBlocksForTab(input: vscode.TabInputTextDiff): Promise<DiffBlock[] | undefined> {
  const cached = blocksForTab(input);
  if (cached?.length) return cached;
  const info = changeFromDiffTab(input);
  if (!info) return undefined;
  const key = `${info.root}|${info.path}|${info.oldPath ?? ''}|${info.left}|${info.right}`;
  let pending = recoverInflight.get(key);
  if (!pending) {
    pending = changeDiffBlocks(info, info.left, info.right)
      .then(blocks => {
        if (blocks?.length) rememberDiffBlocks(input.original, input.modified, blocks);
        return blocks;
      })
      .catch(() => undefined)
      .finally(() => recoverInflight.delete(key));
    recoverInflight.set(key, pending);
  }
  return pending;
}

/** Pure next/prev index with wrap — F7 path. */
export function nextDiffIndex(cur: number, total: number): number {
  if (total <= 0) return 0;
  if (cur >= total) return 1;
  return Math.max(1, cur) + 1;
}

export function prevDiffIndex(cur: number, total: number): number {
  if (total <= 0) return 0;
  if (cur <= 1) return total;
  return cur - 1;
}

function blockRange(bl: DiffBlock, side: 'a' | 'b'): { start: number; end: number } {
  return side === 'b' ? { start: bl.b0, end: bl.b1 } : { start: bl.a0, end: bl.a1 };
}

function blockContainsLine(bl: DiffBlock, line: number, side: 'a' | 'b'): boolean {
  const { start, end } = blockRange(bl, side);
  if (end > start) return line >= start && line < end;
  return line === start || line === start - 1;
}

function blockDistance(bl: DiffBlock, line: number, side: 'a' | 'b'): number {
  const { start, end } = blockRange(bl, side);
  if (end > start) {
    if (line >= start && line < end) return 0;
    if (line < start) return start - line;
    return line - (end - 1);
  }
  return Math.min(Math.abs(line - start), Math.abs(line - (start - 1)));
}

/** Map cursor line → hunk index (exact, else nearest). */
export function diffBlockIndexAt(blocks: DiffBlock[], line: number, side: 'a' | 'b'): number {
  if (!blocks.length) return -1;
  for (let i = 0; i < blocks.length; i++) {
    if (blockContainsLine(blocks[i], line, side)) return i;
  }
  let best = 0;
  let bestDist = Infinity;
  for (let i = 0; i < blocks.length; i++) {
    const d = blockDistance(blocks[i], line, side);
    if (d < bestDist) {
      bestDist = d;
      best = i;
    }
  }
  return best;
}

function showDiffPosition(current: number, total: number) {
  if (!diffStatus) return;
  if (total <= 0) {
    hideDiffCount();
    return;
  }
  const cur = Math.min(Math.max(current, 1), total);
  const label = `${cur}/${total}`;
  if (lastLabel === label && currentPos.total === total) {
    diffStatus.show();
    return;
  }
  currentPos = { cur, total };
  lastLabel = label;
  const tip = translate('Difference {0} of {1}', cur, total);
  diffStatus.text = `$(diff) IdeaGit ${label}`;
  diffStatus.tooltip = `${tip} — ${differenceCountLabel(total)}`;
  diffStatus.backgroundColor = new vscode.ThemeColor('statusBarItem.warningBackground');
  diffStatus.command = 'ideagittool.diff.flashPosition';
  diffStatus.show();
}

function hideDiffCount() {
  currentPos = { cur: 0, total: 0 };
  lastLabel = '';
  diffStatus?.hide();
}

function isDiffTabInput(input: unknown): input is vscode.TabInputTextDiff {
  if (!input || typeof input !== 'object') return false;
  if (input instanceof vscode.TabInputTextDiff) return true;
  const o = input as { original?: unknown; modified?: unknown };
  return o.original instanceof vscode.Uri && o.modified instanceof vscode.Uri;
}

/** IdeaGit-opened diffs: our git scheme, or any URI pair we already tracked (shelf/stash/merge/lh). */
function isIdeaGitDiffInput(input: vscode.TabInputTextDiff): boolean {
  return (
    input.original.scheme === GIT_SCHEME ||
    input.modified.scheme === GIT_SCHEME ||
    !!lookupDiffBlocks(input.modified) ||
    !!lookupDiffBlocks(input.original) ||
    !!(lastDiff && (sameUri(lastDiff.left, input.original) || sameUri(lastDiff.right, input.modified)))
  );
}

function findDiffTabInput(): vscode.TabInputTextDiff | undefined {
  const active = vscode.window.tabGroups.activeTabGroup.activeTab?.input;
  if (isDiffTabInput(active) && isIdeaGitDiffInput(active)) return active;

  let fallback: vscode.TabInputTextDiff | undefined;
  for (const g of vscode.window.tabGroups.all) {
    for (const t of g.tabs) {
      if (!isDiffTabInput(t.input) || !isIdeaGitDiffInput(t.input)) continue;
      if (t.isActive) return t.input;
      fallback ??= t.input;
    }
  }
  if (fallback) return fallback;

  if (
    lastDiff &&
    vscode.window.visibleTextEditors.some(e => sameUri(e.document.uri, lastDiff!.left) || sameUri(e.document.uri, lastDiff!.right))
  ) {
    return { original: lastDiff.left, modified: lastDiff.right } as vscode.TabInputTextDiff;
  }
  return undefined;
}

function keepGracePosition(): boolean {
  if (Date.now() >= openGraceUntil || !lastDiff || !currentPos.total) return false;
  showDiffPosition(currentPos.cur || 1, currentPos.total);
  startDiffPosPoll();
  return true;
}

function editorSide(input: vscode.TabInputTextDiff, editor: vscode.TextEditor): 'a' | 'b' {
  return sameUri(editor.document.uri, input.original) && !sameUri(editor.document.uri, input.modified) ? 'a' : 'b';
}

function indexForDiff(input: vscode.TabInputTextDiff, blocks: DiffBlock[]): number {
  const editors = vscode.window.visibleTextEditors.filter(e => sameUri(e.document.uri, input.modified) || sameUri(e.document.uri, input.original));
  for (const e of editors) {
    const side = editorSide(input, e);
    const line = e.selection.active.line;
    for (let i = 0; i < blocks.length; i++) {
      if (blockContainsLine(blocks[i], line, side)) return i;
    }
  }
  const active = vscode.window.activeTextEditor;
  const preferred =
    (active && editors.includes(active) ? active : undefined) ??
    editors.find(e => sameUri(e.document.uri, input.modified)) ??
    editors[0];
  if (preferred) return diffBlockIndexAt(blocks, preferred.selection.active.line, editorSide(input, preferred));
  return Math.max(0, currentPos.cur - 1);
}

function stepDiffPosition(dir: 'next' | 'prev') {
  if (!currentPos.total) return;
  const cur = dir === 'next' ? nextDiffIndex(currentPos.cur, currentPos.total) : prevDiffIndex(currentPos.cur, currentPos.total);
  showDiffPosition(cur, currentPos.total);
  navLockUntil = Date.now() + NAV_LOCK_MS;
}

function applyDiffPosition(input: vscode.TabInputTextDiff, blocks: DiffBlock[]) {
  startDiffPosPoll();
  if (Date.now() < navLockUntil && currentPos.total === blocks.length) {
    showDiffPosition(currentPos.cur || 1, blocks.length);
    return;
  }
  const idx = indexForDiff(input, blocks);
  showDiffPosition(idx < 0 ? 1 : idx + 1, blocks.length);
}

function clearDiffTracking() {
  stopDiffPosPoll();
  lastDiff = undefined;
  hideDiffCount();
}

async function refreshDiffPosition() {
  try {
    const gen = ++refreshGen;
    const input = findDiffTabInput();
    if (!input) {
      if (!keepGracePosition()) clearDiffTracking();
      return;
    }

    const cached = blocksForTab(input);
    if (cached?.length) {
      applyDiffPosition(input, cached);
      return;
    }
    // Only recover from git URIs; shelf/merge/lh rely on the in-memory cache from openTrackedDiff.
    const ours = input.original.scheme === GIT_SCHEME || input.modified.scheme === GIT_SCHEME;
    if (!ours) {
      if (!keepGracePosition()) clearDiffTracking();
      return;
    }

    const blocks = await ensureBlocksForTab(input);
    if (gen !== refreshGen) return;
    if (!blocks?.length) {
      if (!keepGracePosition()) clearDiffTracking();
      return;
    }
    applyDiffPosition(input, blocks);
  } catch {
    /* never let status-bar polling crash the extension host */
  }
}

function startDiffPosPoll() {
  if (diffPosPoll) return;
  diffPosPoll = setInterval(() => void refreshDiffPosition(), POLL_MS);
}

function stopDiffPosPoll() {
  if (!diffPosPoll) return;
  clearInterval(diffPosPoll);
  diffPosPoll = undefined;
}

/** Called by openChangeDiff after computing blocks. */
export function trackOpenedChangeDiff(left: vscode.Uri, right: vscode.Uri, blocks: DiffBlock[] | undefined) {
  openGraceUntil = Date.now() + OPEN_GRACE_MS;
  if (blocks?.length) {
    rememberDiffBlocks(left, right, blocks);
    showDiffPosition(1, blocks.length);
  } else {
    hideDiffCount();
  }
  setTimeout(() => void refreshDiffPosition(), 100);
  setTimeout(() => void refreshDiffPosition(), 400);
}

/** Status bar + F7/Shift+F7 prev/next for IdeaGitTool diffs. */
export function registerDiffCountStatus(subscriptions: vscode.Disposable[]) {
  setDiffOpenHook(trackOpenedChangeDiff);
  subscriptions.push({ dispose: () => setDiffOpenHook(undefined) });

  diffStatus = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 10_000);
  diffStatus.name = 'IdeaGitTool Diff';
  subscriptions.push(diffStatus, { dispose: () => stopDiffPosPoll() });

  const update = () => void refreshDiffPosition();
  subscriptions.push(
    vscode.window.tabGroups.onDidChangeTabs(update),
    vscode.window.tabGroups.onDidChangeTabGroups(update),
    vscode.window.onDidChangeActiveTextEditor(update),
    vscode.window.onDidChangeTextEditorSelection(update),
  );

  const wrapNav = (id: string) =>
    vscode.commands.registerCommand(id, async () => {
      try {
        const dir = id === 'ideagittool.diff.nextChange' ? 'next' : 'prev';
        stepDiffPosition(dir);
        await vscode.commands.executeCommand(
          dir === 'next' ? 'workbench.action.compareEditor.nextChange' : 'workbench.action.compareEditor.previousChange',
        );
        setTimeout(update, 50);
        setTimeout(update, 200);
      } catch {
        /* built-in nav may fail if not in a compare editor */
      }
    });
  subscriptions.push(wrapNav('ideagittool.diff.nextChange'), wrapNav('ideagittool.diff.previousChange'));

  subscriptions.push(
    vscode.commands.registerCommand('ideagittool.diff.flashPosition', () => {
      if (!currentPos.total) return;
      void vscode.window.showInformationMessage(translate('Difference {0} of {1}', currentPos.cur, currentPos.total));
    }),
  );
  update();
}
