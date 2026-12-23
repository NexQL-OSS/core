import { randomBytes } from 'crypto';
import * as vscode from 'vscode';
import type { QueryExecutionOutput } from '../../services/execution/queryExecutionTypes';
import {
  MAX_FILES,
  MAX_RESULT_TABS,
  type FromResultsView,
  type ResultsFile,
  type ResultTab,
  type RunStatus,
  type ToResultsView,
} from './resultsModel';

export const RESULTS_VIEW_ID = 'nexql.sqlResults';
const VISIBLE_CONTEXT = 'nexql.sqlResultsVisible';

/** What the view asks from the owner of a file. */
export interface ResultsOwner {
  run(): void;
  runAgain(): void;
  cancel(): void;
  explain(): void;
  endTransaction(command: 'COMMIT' | 'ROLLBACK'): void;
  jump(tab: ResultTab): void;
  loadAll(tab: ResultTab): void;
  export(tab: ResultTab, format: string): void;
}

export type ResultsFileInfo = Pick<ResultsFile, 'name' | 'connection' | 'environment' | 'readOnly'>;

/** The parts of a `WebviewView` and a `WebviewPanel` this needs. */
interface Host {
  webview: vscode.Webview;
  show(): void;
  setTitle(title: string, description: string): void;
}

function plainSummary(markdown: string): string {
  return markdown.replace(/^#+\s*/gm, '').replace(/\*\*/g, '').trim();
}

/**
 * The results of all SQL documents of a window, one tab per file: in the panel area, or in an editor
 * column (`postgresExplorer.sqlFiles.resultsLocation`). Rows live only in memory.
 */
export class SqlResultsView implements vscode.WebviewViewProvider, vscode.Disposable {
  private static instance: SqlResultsView | undefined;

  static getInstance(context: vscode.ExtensionContext): SqlResultsView {
    return (SqlResultsView.instance ??= new SqlResultsView(context));
  }

  private readonly files = new Map<string, { state: ResultsFile; owner: ResultsOwner }>();
  private active: string | undefined;
  private view: Host | undefined;
  private panel: Host | undefined;
  private nextTab = 1;
  private readonly liveTab = new Map<string, string>();
  private readonly disposables: vscode.Disposable[] = [];

  private constructor(private readonly context: vscode.ExtensionContext) {
    this.disposables.push(
      vscode.window.registerWebviewViewProvider(RESULTS_VIEW_ID, this, {
        webviewOptions: { retainContextWhenHidden: true },
      }),
    );
    context.subscriptions.push(this);
  }

  // --- where it is shown ----------------------------------------------------

  resolveWebviewView(view: vscode.WebviewView): void {
    const host: Host = {
      webview: view.webview,
      show: () => view.show(true),
      setTitle: (title, description) => {
        view.title = title;
        view.description = description;
      },
    };
    this.view = host;
    view.onDidDispose(() => {
      if (this.view === host) {
        this.view = undefined;
      }
    });
    this.attach(host);
  }

  private openPanel(): void {
    const panel = vscode.window.createWebviewPanel(
      RESULTS_VIEW_ID,
      'NexQL Results',
      { viewColumn: vscode.ViewColumn.Beside, preserveFocus: true },
      { retainContextWhenHidden: true },
    );
    const host: Host = {
      webview: panel.webview,
      show: () => {
        if (!panel.visible) {
          panel.reveal(undefined, true);
        }
      },
      setTitle: (title) => {
        panel.title = title;
      },
    };
    this.panel = host;
    panel.onDidDispose(() => {
      this.panel = undefined;
    });
    this.attach(host);
  }

  private attach(host: Host): void {
    host.webview.options = {
      enableScripts: true,
      localResourceRoots: [vscode.Uri.joinPath(this.context.extensionUri, 'dist')],
    };
    host.webview.onDidReceiveMessage((message: FromResultsView) => this.onMessage(host, message), undefined, this.disposables);
    host.webview.html = this.html(host.webview);
    this.updateTitle();
  }

  private html(webview: vscode.Webview): string {
    const nonce = randomBytes(16).toString('hex');
    const script = webview.asWebviewUri(vscode.Uri.joinPath(this.context.extensionUri, 'dist', 'sql-results.js'));
    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; script-src 'nonce-${nonce}';">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>NexQL Results</title>
</head>
<body><main id="root"></main><script nonce="${nonce}" src="${script}"></script></body>
</html>`;
  }

  /** Shows the results of a file. The editor keeps the focus. */
  async reveal(uri: vscode.Uri): Promise<void> {
    const key = uri.toString();
    if (this.files.has(key)) {
      this.active = key;
      this.post({ type: 'active', uri: key });
      this.updateTitle();
    }
    const beside =
      vscode.workspace.getConfiguration('postgresExplorer.sqlFiles').get<string>('resultsLocation', 'panel') === 'beside';
    if (beside) {
      if (this.panel) {
        this.panel.show();
      } else {
        this.openPanel();
      }
      return;
    }
    if (this.view) {
      this.view.show();
      return;
    }
    await this.offer();
    await vscode.commands.executeCommand(`${RESULTS_VIEW_ID}.focus`, { preserveFocus: true });
  }

  /** Adds the empty view to the panel area. Not done before a file is connected. */
  async offer(): Promise<void> {
    await vscode.commands.executeCommand('setContext', VISIBLE_CONTEXT, true);
  }

  private post(message: ToResultsView): void {
    for (const host of [this.view, this.panel]) {
      void host?.webview.postMessage(message);
    }
  }

  private updateTitle(): void {
    const file = this.active ? this.files.get(this.active)?.state : undefined;
    const title = file ? `${file.name} · ${file.connection}` : 'Results';
    const description = [file?.environment?.toUpperCase(), file?.readOnly ? 'read-only' : undefined].filter(Boolean).join(' · ');
    this.view?.setTitle(title, description);
    this.panel?.setTitle(description ? `${title} · ${description}` : title, '');
  }

  // --- files and results ----------------------------------------------------

  setFile(uri: vscode.Uri, info: ResultsFileInfo, owner: ResultsOwner): void {
    const key = uri.toString();
    const existing = this.files.get(key);
    const state: ResultsFile = existing
      ? { ...existing.state, ...info }
      : { uri: key, ...info, status: 'idle', tabs: [], notShown: 0 };
    this.files.set(key, { state, owner });
    if (!existing) {
      this.active ??= key;
      this.dropOldFiles(key);
    }
    this.postFile(key);
  }

  hasFile(uri: vscode.Uri): boolean {
    return this.files.has(uri.toString());
  }

  update(uri: vscode.Uri, patch: Partial<Pick<ResultsFile, 'status' | 'transaction'>>): void {
    const entry = this.files.get(uri.toString());
    if (entry) {
      Object.assign(entry.state, patch);
      this.postFile(entry.state.uri);
    }
  }

  startRun(uri: vscode.Uri): void {
    const state = this.files.get(uri.toString())?.state;
    if (!state) {
      return;
    }
    state.tabs = state.tabs.filter((t) => t.pinned);
    state.notShown = 0;
    state.status = 'running';
    state.activeTab = undefined;
    this.liveTab.delete(state.uri);
    this.postFile(state.uri);
  }

  endRun(uri: vscode.Uri, status: RunStatus): void {
    this.update(uri, { status });
  }

  addOutput(uri: vscode.Uri, output: QueryExecutionOutput, canJump: boolean): void {
    const state = this.files.get(uri.toString())?.state;
    if (!state || output.kind === 'cancelled') {
      return;
    }
    const live = this.liveTab.get(state.uri);
    const id = output.kind === 'notices-live' && live ? live : `r${this.nextTab++}`;
    if (output.kind === 'notices-live') {
      this.liveTab.set(state.uri, id);
    } else if (live) {
      state.tabs = state.tabs.filter((t) => t.id !== live);
      this.liveTab.delete(state.uri);
    }

    const tab = this.toTab(id, output, canJump);
    const at = state.tabs.findIndex((t) => t.id === id);
    if (at >= 0) {
      state.tabs[at] = tab;
    } else {
      this.makeRoom(state);
      state.tabs.push(tab);
    }
    // The last result is the one to look at, unless something failed before it.
    const shown = state.tabs.find((t) => t.id === state.activeTab);
    if (!shown || shown.pinned || shown.kind !== 'error') {
      state.activeTab = id;
    }
    this.post({ type: 'tab', uri: state.uri, tab });
    this.postFile(state.uri);
  }

  private toTab(id: string, output: Exclude<QueryExecutionOutput, { kind: 'cancelled' }>, canJump: boolean): ResultTab {
    if (output.kind === 'result') {
      const { tableInfo: _noInlineEdit, ...data } = output.data;
      const number = data.statement && data.statement.total > 1 ? `${data.statement.index + 1} · ` : '';
      const truncated = data.autoLimitApplied === true && data.rows.length >= (data.autoLimitValue ?? Infinity);
      return { id, label: `${number}${data.command ?? 'Result'}`, pinned: false, kind: 'result', data, truncated };
    }
    if (output.kind === 'error') {
      const { statement, errorOffset } = output.data;
      const number = statement && statement.total > 1 ? `${statement.index + 1} · ` : '';
      return {
        id,
        label: `${number}Error`,
        pinned: false,
        kind: 'error',
        data: output.data,
        canJump: canJump && (errorOffset !== undefined || (statement?.total ?? 0) > 1),
      };
    }
    if (output.kind === 'notices-live') {
      return { id, label: 'Notices', pinned: false, kind: 'message', text: output.data.notices.map((n) => n.message).join('\n') };
    }
    return { id, label: 'Summary', pinned: false, kind: 'message', text: plainSummary(output.data) };
  }

  /** Keeps the newest results; an error stays longer than a result. */
  private makeRoom(state: ResultsFile): void {
    const loose = state.tabs.filter((t) => !t.pinned);
    if (loose.length < MAX_RESULT_TABS) {
      return;
    }
    const drop = loose.find((t) => t.kind !== 'error') ?? loose[0];
    state.tabs = state.tabs.filter((t) => t !== drop);
    state.notShown++;
  }

  private dropOldFiles(keep: string): void {
    for (const [key, { state }] of this.files) {
      if (this.files.size <= MAX_FILES) {
        return;
      }
      if (key !== keep && state.status !== 'running' && !state.transaction && !state.tabs.some((t) => t.pinned)) {
        this.remove(vscode.Uri.parse(key));
      }
    }
  }

  rename(from: vscode.Uri, to: vscode.Uri, name: string): void {
    const entry = this.files.get(from.toString());
    if (!entry) {
      return;
    }
    this.files.delete(from.toString());
    entry.state.uri = to.toString();
    entry.state.name = name;
    this.files.set(entry.state.uri, entry);
    if (this.active === from.toString()) {
      this.active = entry.state.uri;
    }
    this.postAll();
  }

  remove(uri: vscode.Uri): void {
    const key = uri.toString();
    if (!this.files.delete(key)) {
      return;
    }
    this.liveTab.delete(key);
    if (this.active === key) {
      this.active = this.files.keys().next().value;
    }
    this.postAll();
  }

  private postFile(key: string): void {
    const state = this.files.get(key)?.state;
    if (state) {
      const { tabs, ...file } = state;
      this.post({ type: 'file', file, tabIds: tabs.map((t) => t.id) });
      if (key === this.active) {
        this.updateTitle();
      }
    }
  }

  private postAll(): void {
    this.post({ type: 'files', files: [...this.files.values()].map((f) => f.state), active: this.active });
    this.updateTitle();
  }

  // --- messages from the view -----------------------------------------------

  private onMessage(host: Host, message: FromResultsView): void {
    if (message.type === 'ready') {
      void host.webview.postMessage({
        type: 'files',
        files: [...this.files.values()].map((f) => f.state),
        active: this.active,
      } satisfies ToResultsView);
      return;
    }
    if (message.type === 'showErrorMessage') {
      void vscode.window.showErrorMessage(String(message.message));
      return;
    }
    const entry = this.files.get(message.uri);
    if (!entry) {
      return;
    }
    const { state, owner } = entry;
    const tab = 'tab' in message ? state.tabs.find((t) => t.id === message.tab) : undefined;
    switch (message.type) {
      case 'selectFile':
        this.active = state.uri;
        this.updateTitle();
        break;
      case 'closeFile':
        if (state.status !== 'running') {
          this.remove(vscode.Uri.parse(state.uri));
        }
        break;
      case 'run':
        owner.run();
        break;
      case 'runAgain':
        owner.runAgain();
        break;
      case 'cancel':
        owner.cancel();
        break;
      case 'explain':
        owner.explain();
        break;
      case 'commit':
        owner.endTransaction('COMMIT');
        break;
      case 'rollback':
        owner.endTransaction('ROLLBACK');
        break;
      default:
        if (tab) {
          this.onTabMessage(message, state, tab, owner);
        }
    }
  }

  private onTabMessage(message: FromResultsView, state: ResultsFile, tab: ResultTab, owner: ResultsOwner): void {
    switch (message.type) {
      case 'selectTab':
        state.activeTab = tab.id;
        break;
      case 'pin':
        tab.pinned = !tab.pinned;
        this.post({ type: 'tab', uri: state.uri, tab });
        this.postFile(state.uri);
        break;
      case 'closeTab':
        state.tabs = state.tabs.filter((t) => t !== tab);
        if (state.activeTab === tab.id) {
          state.activeTab = state.tabs[state.tabs.length - 1]?.id;
        }
        this.postFile(state.uri);
        break;
      case 'jump':
        owner.jump(tab);
        break;
      case 'loadAll':
        owner.loadAll(tab);
        break;
      case 'export':
        owner.export(tab, message.format);
        break;
    }
  }

  dispose(): void {
    this.disposables.forEach((d) => d.dispose());
    SqlResultsView.instance = undefined;
  }
}
