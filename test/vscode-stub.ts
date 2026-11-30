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
};
export class RelativePattern {
  constructor(public base: unknown, public pattern: string) {}
}
export const Uri = {
  file: (p: string) => ({
    fsPath: p,
    path: p,
    scheme: 'file',
    with(q: object) {
      return { ...this, ...q };
    },
  }),
  joinPath: (u: { fsPath?: string } | undefined, ...p: string[]) => ({ fsPath: [u?.fsPath ?? '', ...p].join('/'), path: [u?.fsPath ?? '', ...p].join('/') }),
  parse: (s: string) => ({ fsPath: s, path: s, scheme: 'file' }),
};
export const window = {
  createOutputChannel: () => ({ appendLine() {}, show() {} }),
  createStatusBarItem: () => ({ text: '', tooltip: '', show() {}, hide() {}, dispose() {} }),
  tabGroups: { activeTabGroup: { activeTab: undefined }, onDidChangeTabs: () => ({ dispose() {} }), onDidChangeTabGroups: () => ({ dispose() {} }) },
  onDidChangeActiveTextEditor: () => ({ dispose() {} }),
  onDidChangeActiveColorTheme: () => ({ dispose() {} }),
  activeTextEditor: undefined as undefined,
  activeColorTheme: { kind: 2 },
};
export const StatusBarAlignment = { Left: 1, Right: 2 };
export const ColorThemeKind = { Light: 1, Dark: 2, HighContrast: 3, HighContrastLight: 4 };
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
