// Minimal stand-in for the vscode module so that host logic can run in node:test.
export class EventEmitter<T> {
  private listeners: ((e: T) => void)[] = [];
  event = (l: (e: T) => void) => {
    this.listeners.push(l);
    return { dispose: () => (this.listeners = this.listeners.filter(x => x !== l)) };
  };
  fire(e: T) {
    this.listeners.forEach(l => l(e));
  }
  dispose() {}
}
export const workspace = {
  getConfiguration: () => ({ get: (_k: string, d: unknown) => d }),
  createFileSystemWatcher: () => ({ onDidChange() {}, onDidCreate() {}, onDidDelete() {}, dispose() {} }),
  onDidChangeWorkspaceFolders: () => ({ dispose() {} }),
  onDidChangeConfiguration: () => ({ dispose() {} }),
  workspaceFolders: [],
  openTextDocument: async () => ({ getText: () => '' }),
  textDocuments: [] as { uri: unknown; getText: () => string }[],
  fs: { readFile: async () => new Uint8Array() },
};
export class RelativePattern {
  constructor(public base: unknown, public pattern: string) {}
}
function uriObj(init: Record<string, unknown>) {
  const u = {
    ...init,
    with(q: object) {
      return uriObj({ ...this, ...q });
    },
    toString() {
      return `${this.scheme}:${this.fsPath ?? this.path ?? ''}?${this.query ?? ''}`;
    },
  };
  return u;
}
export const Uri = {
  file: (p: string) => uriObj({ fsPath: p, path: p, scheme: 'file', query: '' }),
  joinPath: (u: { fsPath?: string } | undefined, ...p: string[]) => uriObj({ fsPath: [u?.fsPath ?? '', ...p].join('/'), path: [u?.fsPath ?? '', ...p].join('/'), scheme: 'file', query: '' }),
  parse: (s: string) => uriObj({ fsPath: s, path: s, scheme: 'file', query: '' }),
};
export const lastDiffCalls: { left: unknown; right: unknown; title: string }[] = [];
export const commands = {
  executeCommand: async (id: string, ...args: unknown[]) => {
    if (id === 'vscode.diff') {
      lastDiffCalls.push({ left: args[0], right: args[1], title: String(args[2] ?? '') });
    }
  },
  registerCommand: (_id: string, _fn: (...args: unknown[]) => unknown) => ({ dispose() {} }),
};
export const window = {
  createOutputChannel: () => ({ appendLine() {}, show() {} }),
  createStatusBarItem: () => ({ text: '', tooltip: '', show() {}, hide() {}, dispose() {} }),
  setStatusBarMessage: () => ({ dispose() {} }),
  tabGroups: {
    activeTabGroup: { activeTab: undefined, tabs: [] as unknown[] },
    all: [] as { activeTab?: unknown; tabs: unknown[] }[],
    onDidChangeTabs: () => ({ dispose() {} }),
    onDidChangeTabGroups: () => ({ dispose() {} }),
  },
  onDidChangeActiveTextEditor: () => ({ dispose() {} }),
  onDidChangeTextEditorSelection: () => ({ dispose() {} }),
  onDidChangeTextEditorVisibleRanges: () => ({ dispose() {} }),
  onDidChangeActiveColorTheme: () => ({ dispose() {} }),
  visibleTextEditors: [] as unknown[],
  activeTextEditor: undefined as undefined,
  activeColorTheme: { kind: 2 },
};
export const StatusBarAlignment = { Left: 1, Right: 2 };
export const ColorThemeKind = { Light: 1, Dark: 2, HighContrast: 3, HighContrastLight: 4 };
export class ThemeColor {
  constructor(public id: string) {}
}
export class Range {
  constructor(public a: number, public b: number, public c: number, public d: number) {}
}
export class CodeLens {
  constructor(public range: Range, public command?: { title: string; command: string }) {}
}
export const languages = {
  registerCodeLensProvider: () => ({ dispose() {} }),
};
export class TabInputTextDiff {}
export const QuickPickItemKind = { Separator: -1, Default: 0 };
export class ThemeIcon {
  constructor(public id: string) {}
}
export const l10n = {
  bundle: undefined,
  t: (message: string, ...args: unknown[]) => message.replace(/\{(\d+)\}/g, (m, i) => (i < args.length ? String(args[i]) : m)),
};
export class Disposable {
  constructor(private fn: () => void) {}
  dispose() {
    this.fn();
  }
}
