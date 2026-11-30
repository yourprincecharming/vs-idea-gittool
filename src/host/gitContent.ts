import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { translate } from '../shared/l10n';
import { git } from '../git/exec';
import { RepositoryManager } from '../git/manager';
import { DiffBlock, diffLines, splitLines } from '../shared/lineDiff';
import { Change } from '../shared/types';

export const GIT_SCHEME = 'ideagittool-git';

/** Optional hook so diffPosition can track opens without a circular import. */
type DiffOpenHook = (left: vscode.Uri, right: vscode.Uri, blocks: DiffBlock[] | undefined) => void;
let diffOpenHook: DiffOpenHook | undefined;
export function setDiffOpenHook(hook: DiffOpenHook | undefined) {
  diffOpenHook = hook;
}

/** Special revisions understood by the content provider. */
export const REV_EMPTY = '~empty';
export const REV_INDEX = ':0';

interface GitUriQuery {
  root: string;
  path: string;
  ref: string;
  /** Current path when the original side of a multi-diff is a renamed file. */
  sourcePath?: string;
}

/** Builds a read-only URI that shows `relPath` at revision `ref`. */
export function toGitUri(root: string, relPath: string, ref: string, sourcePath?: string): vscode.Uri {
  const query: GitUriQuery = { root, path: relPath, ref, sourcePath };
  return vscode.Uri.file(path.join(root, relPath)).with({ scheme: GIT_SCHEME, query: JSON.stringify(query) });
}

export function fromGitUri(uri: vscode.Uri): GitUriQuery {
  try {
    return JSON.parse(uri.query) as GitUriQuery;
  } catch {
    throw new Error(`Invalid ${GIT_SCHEME} URI query`);
  }
}

export class GitContentProvider implements vscode.TextDocumentContentProvider, vscode.FileSystemProvider {
  private readonly emitter = new vscode.EventEmitter<vscode.FileChangeEvent[]>();
  readonly onDidChangeFile = this.emitter.event;

  constructor(private readonly repos: RepositoryManager) {}

  async provideTextDocumentContent(uri: vscode.Uri): Promise<string> {
    return (await this.readFile(uri)).toString();
  }

  // A read-only file system provider gives binary support (images) and proper language detection.
  watch(): vscode.Disposable {
    return new vscode.Disposable(() => undefined);
  }

  async stat(uri: vscode.Uri): Promise<vscode.FileStat> {
    const data = await this.readFile(uri);
    return { type: vscode.FileType.File, ctime: 0, mtime: 0, size: data.length, permissions: vscode.FilePermission.Readonly };
  }

  readDirectory(): [string, vscode.FileType][] {
    return [];
  }

  createDirectory(): void {
    throw vscode.FileSystemError.NoPermissions();
  }

  async readFile(uri: vscode.Uri): Promise<Uint8Array> {
    try {
      const q = fromGitUri(uri);
      if (q.ref === REV_EMPTY) return new Uint8Array();
      await this.repos.ready();
      const repo = this.repos.get(q.root) ?? (await this.repos.open(q.root, false));
      if (!repo) return new Uint8Array();
      return await repo.show(q.ref, q.path);
    } catch {
      return new Uint8Array();
    }
  }

  writeFile(): void {
    throw vscode.FileSystemError.NoPermissions();
  }

  delete(): void {
    throw vscode.FileSystemError.NoPermissions();
  }

  rename(): void {
    throw vscode.FileSystemError.NoPermissions();
  }
}

export function shortHash(ref: string) {
  return /^[0-9a-f]{40}$/i.test(ref) ? ref.slice(0, 8) : ref;
}

function revLabel(ref: string) {
  if (ref === REV_EMPTY) return translate('Empty');
  if (ref === REV_INDEX) return translate('Staged');
  if (ref === 'WORKTREE') return translate('Local');
  return shortHash(ref);
}

/** IntelliJ Diff Viewer count text ("3 differences"). */
export function differenceCountLabel(count: number): string {
  if (count <= 0) return translate('No differences');
  return count === 1 ? translate('{0} difference', 1) : translate('{0} differences', count);
}

/** Reads file text at a revision via git/fs — avoids vscode.workspace.fs on custom schemes (can fail silently). */
async function readChangeText(root: string, relPath: string, ref: string): Promise<string | undefined> {
  try {
    if (ref === REV_EMPTY) return '';
    if (ref === 'WORKTREE') return await fs.readFile(path.join(root, relPath), 'utf8');
    const spec = ref === REV_INDEX ? `:${relPath}` : `${ref}:${relPath}`;
    const r = await git(['show', spec], { cwd: root, allowFailure: true, quiet: true, binary: true });
    if (r.exitCode !== 0 || !r.buffer) return undefined;
    if (r.buffer.includes(0)) return undefined;
    return r.buffer.toString('utf8');
  } catch {
    return undefined;
  }
}

/** Difference blocks between two revisions of a change. Exported for tests. */
export async function changeDiffBlocks(change: Change, left: string, right: string): Promise<DiffBlock[] | undefined> {
  const leftPath = change.oldPath ?? change.path;
  const leftRef = change.status === 'A' || change.status === '?' ? REV_EMPTY : left;
  const rightRef = change.status === 'D' ? REV_EMPTY : right;
  const [a, b] = await Promise.all([readChangeText(change.root, leftPath, leftRef), readChangeText(change.root, change.path, rightRef)]);
  if (a === undefined || b === undefined) return undefined;
  return diffLines(splitLines(a), splitLines(b));
}

/** Counts IntelliJ-style difference blocks between two revisions of a change. Exported for tests. */
export async function countChangeDifferences(change: Change, left: string, right: string): Promise<number | undefined> {
  const blocks = await changeDiffBlocks(change, left, right);
  return blocks?.length;
}

/** Tab title for a single-file diff, including the difference count when known. */
export function diffEditorTitle(fileName: string, left: string, right: string, count: number | undefined): string {
  const revs = `${revLabel(left)} ↔ ${revLabel(right)}`;
  return count === undefined ? `${fileName} (${revs})` : `${fileName} — ${differenceCountLabel(count)} (${revs})`;
}

/** Inserts "N differences" into a free-form diff title (shelf / stash / merge / local history). */
export function titleWithDifferenceCount(baseTitle: string, count: number | undefined): string {
  if (count === undefined) return baseTitle;
  const label = differenceCountLabel(count);
  const m = /^(.*?)(\s*\([^)]*\))$/.exec(baseTitle);
  if (m) return `${m[1]} — ${label}${m[2]}`;
  return `${baseTitle} — ${label}`;
}

/** Read either side of a diff for hunk counting (file, git scheme, lh, temp docs). */
async function readUriText(uri: vscode.Uri): Promise<string | undefined> {
  try {
    const doc = await vscode.workspace.openTextDocument(uri);
    return doc.getText();
  } catch {
    try {
      if (uri.scheme === 'file') return await fs.readFile(uri.fsPath, 'utf8');
    } catch {
      /* ignore */
    }
    return undefined;
  }
}

export type DiffShowOptions = { preview?: boolean; viewColumn?: vscode.ViewColumn; preserveFocus?: boolean };

/**
 * Opens any two URIs in a diff with IdeaGit difference count + live c/t tracking.
 * Use for shelf / stash / merge / local history (and any non-Change path).
 */
export async function openTrackedDiff(left: vscode.Uri, right: vscode.Uri, title: string, opts: DiffShowOptions = {}): Promise<void> {
  let blocks: DiffBlock[] | undefined;
  try {
    const [a, b] = await Promise.all([readUriText(left), readUriText(right)]);
    if (a !== undefined && b !== undefined) blocks = diffLines(splitLines(a), splitLines(b));
  } catch {
    blocks = undefined;
  }
  const fullTitle = titleWithDifferenceCount(title, blocks?.length);
  try {
    diffOpenHook?.(left, right, blocks);
  } catch {
    /* position UI must not block opening the diff */
  }
  await vscode.commands.executeCommand('vscode.diff', left, right, fullTitle, {
    preview: opts.preview ?? true,
    viewColumn: opts.viewColumn,
    preserveFocus: opts.preserveFocus,
  } satisfies vscode.TextDocumentShowOptions);
}

/**
 * Opens a diff of one change between two revisions.
 * `right` may be 'WORKTREE' to compare with the local file.
 */
export async function openChangeDiff(
  change: Change,
  left: string,
  right: string,
  opts: DiffShowOptions = {},
): Promise<{ original: vscode.Uri; modified: vscode.Uri }> {
  const leftPath = change.oldPath ?? change.path;
  const leftUri = change.status === 'A' || change.status === '?' ? toGitUri(change.root, leftPath, REV_EMPTY) : toGitUri(change.root, leftPath, left);
  let rightUri: vscode.Uri;
  if (change.status === 'D') rightUri = toGitUri(change.root, change.path, REV_EMPTY);
  else if (right === 'WORKTREE') rightUri = vscode.Uri.file(path.join(change.root, change.path));
  else rightUri = toGitUri(change.root, change.path, right);
  const name = path.posix.basename(change.path);
  let blocks: DiffBlock[] | undefined;
  try {
    blocks = await changeDiffBlocks(change, left, right);
  } catch {
    blocks = undefined;
  }
  const title = diffEditorTitle(name, left, right, blocks?.length);
  try {
    diffOpenHook?.(leftUri, rightUri, blocks);
  } catch {
    /* position UI must not block opening the diff */
  }
  await vscode.commands.executeCommand('vscode.diff', leftUri, rightUri, title, {
    preview: opts.preview ?? true,
    viewColumn: opts.viewColumn,
    preserveFocus: opts.preserveFocus,
  } satisfies vscode.TextDocumentShowOptions);
  return { original: leftUri, modified: rightUri };
}

/**
 * Opens a multi-file diff (VS Code "changes" editor), like IntelliJ's diff window with file navigation.
 */
export async function openMultiDiff(title: string, changes: Change[], left: (c: Change) => string, right: (c: Change) => string) {
  const resources = changes.map(c => {
    const l = left(c);
    const r = right(c);
    const leftUri = c.status === 'A' || c.status === '?' ? undefined : toGitUri(c.root, c.oldPath ?? c.path, l, c.path);
    const rightUri = c.status === 'D' ? undefined : r === 'WORKTREE' ? vscode.Uri.file(path.join(c.root, c.path)) : toGitUri(c.root, c.path, r);
    return [vscode.Uri.file(path.join(c.root, c.path)), leftUri, rightUri];
  });
  await vscode.commands.executeCommand('vscode.changes', title, resources);
}
