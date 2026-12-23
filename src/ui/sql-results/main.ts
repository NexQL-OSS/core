import type { FromResultsView, ResultsFile, ResultTab, RunStatus, ToResultsView } from '../../features/sqlFile/resultsModel';
import { createInlineBanner } from '../../renderer/components/InlineBanner';
import { normalizeNoticesPayload, renderNoticesPanel } from '../../renderer/components/notices/NoticesPanel';
import { TableRenderer } from '../../renderer/components/table/TableRenderer';
import { ensureRendererBrandStyles } from '../renderer/rendererStyles';
import { RESULTS_CSS } from './styles';

/** The results view of `.sql` files and Query Studio. Read-only: cells cannot be edited here. */

interface VsCodeApi {
  postMessage(message: FromResultsView): void;
}

const STATUS_TEXT: Record<RunStatus, string> = {
  idle: '',
  running: 'Running…',
  done: 'Done',
  failed: 'Failed',
  cancelled: 'Cancelled',
  lost: 'Connection lost',
  stale: '',
};

const EXPORTS: Array<[format: string, label: string]> = [
  ['csv', 'CSV…'],
  ['excel', 'Excel…'],
  ['json', 'JSON…'],
  ['markdown', 'Markdown…'],
  ['clipboard', 'Copy to clipboard'],
];

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = ''): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) {
    node.className = className;
  }
  if (text) {
    node.textContent = text;
  }
  return node;
}

export class ResultsApp {
  private readonly files = new Map<string, ResultsFile>();
  private active: string | undefined;
  private readonly fileBar = el('div', 'files');
  private readonly head = el('div', 'head');
  private readonly tabBar = el('div', 'tabs');
  private readonly body = el('div', 'body');
  /** Rendered results stay, so that sorting and scrolling survive a change of tab. */
  private readonly bodies = new Map<string, { tab: ResultTab; node: HTMLElement; table?: TableRenderer }>();

  constructor(
    root: HTMLElement,
    private readonly api: VsCodeApi,
  ) {
    ensureRendererBrandStyles();
    const style = el('style');
    style.textContent = RESULTS_CSS;
    document.head.appendChild(style);
    this.fileBar.setAttribute('role', 'tablist');
    this.fileBar.setAttribute('aria-label', 'Files');
    this.tabBar.setAttribute('role', 'tablist');
    this.tabBar.setAttribute('aria-label', 'Results');
    this.body.setAttribute('role', 'tabpanel');
    root.append(this.fileBar, this.head, this.tabBar, this.body);
    this.render();
  }

  receive(message: ToResultsView): void {
    switch (message.type) {
      case 'files':
        this.files.clear();
        message.files.forEach((f) => this.files.set(f.uri, f));
        this.active = message.active;
        break;
      case 'file': {
        const known = this.files.get(message.file.uri)?.tabs ?? [];
        const tabs = message.tabIds.flatMap((id) => known.find((t) => t.id === id) ?? []);
        this.files.set(message.file.uri, { ...message.file, tabs });
        this.active ??= message.file.uri;
        break;
      }
      case 'tab': {
        const file = this.files.get(message.uri);
        if (!file) {
          return;
        }
        const at = file.tabs.findIndex((t) => t.id === message.tab.id);
        if (at >= 0) {
          file.tabs[at] = message.tab;
        } else {
          file.tabs.push(message.tab);
        }
        // The `file` message that follows tells which tabs stay and which one is shown.
        return;
      }
      case 'active':
        this.active = message.uri;
        break;
      default:
        return;
    }
    this.render();
  }

  private post(message: FromResultsView): void {
    this.api.postMessage(message);
  }

  private render(): void {
    this.dropBodies();
    const file = this.active ? this.files.get(this.active) : undefined;
    this.renderFiles();
    this.renderHead(file);
    this.renderTabs(file);
    this.renderBody(file);
  }

  private dropBodies(): void {
    const alive = new Set([...this.files.values()].flatMap((f) => f.tabs.map((t) => t.id)));
    for (const [id, entry] of this.bodies) {
      if (!alive.has(id)) {
        entry.table?.dispose();
        entry.node.remove();
        this.bodies.delete(id);
      }
    }
  }

  // --- tab strips -----------------------------------------------------------

  /** One tab stop per strip; arrow keys move inside it. */
  private tab(bar: HTMLElement, label: string, selected: boolean, select: () => void, close?: () => void): HTMLElement {
    const wrap = el('span', `tab${selected ? ' tab--on' : ''}`);
    const button = el('button', 'tab__label', label);
    button.type = 'button';
    button.setAttribute('role', 'tab');
    button.setAttribute('aria-selected', String(selected));
    button.tabIndex = selected ? 0 : -1;
    button.onclick = select;
    button.onkeydown = (e) => {
      const buttons = [...bar.querySelectorAll<HTMLElement>('[role=tab]')];
      const at = buttons.indexOf(button);
      const next = { ArrowRight: at + 1, ArrowLeft: at - 1, Home: 0, End: buttons.length - 1 }[e.key];
      if (next !== undefined) {
        e.preventDefault();
        buttons[(next + buttons.length) % buttons.length].click();
        bar.querySelector<HTMLElement>('[aria-selected=true]')?.focus();
      } else if (e.key === 'Delete' && close) {
        close();
      }
    };
    wrap.append(button);
    if (close) {
      const x = el('button', 'tab__close', '×');
      x.type = 'button';
      x.title = 'Close';
      x.setAttribute('aria-label', `Close ${label}`);
      x.onclick = close;
      wrap.append(x);
    }
    return wrap;
  }

  private renderFiles(): void {
    const files = [...this.files.values()];
    this.fileBar.hidden = files.length < 2;
    this.fileBar.replaceChildren(
      ...files.map((f) => {
        const mark = f.status === 'running' ? ' ●' : f.transaction ? ' ◆' : '';
        const tab = this.tab(
          this.fileBar,
          f.name + mark,
          f.uri === this.active,
          () => {
            this.active = f.uri;
            this.post({ type: 'selectFile', uri: f.uri });
            this.render();
          },
          f.status === 'running' ? undefined : () => this.post({ type: 'closeFile', uri: f.uri }),
        );
        tab.title = `${f.name} · ${f.connection}`;
        return tab;
      }),
    );
  }

  private renderTabs(file: ResultsFile | undefined): void {
    const tabs = file?.tabs ?? [];
    this.tabBar.hidden = tabs.length === 0;
    if (!file) {
      return;
    }
    const nodes: HTMLElement[] = tabs.map((t) => {
      const tab = this.tab(
        this.tabBar,
        (t.pinned ? '📌 ' : '') + t.label,
        t.id === file.activeTab,
        () => {
          file.activeTab = t.id;
          this.post({ type: 'selectTab', uri: file.uri, tab: t.id });
          this.render();
        },
        () => this.post({ type: 'closeTab', uri: file.uri, tab: t.id }),
      );
      tab.classList.toggle('tab--error', t.kind === 'error');
      return tab;
    });
    if (file.notShown > 0) {
      nodes.push(el('span', 'tabs__more', `${file.notShown} earlier result${file.notShown === 1 ? '' : 's'} not kept`));
    }
    this.tabBar.replaceChildren(...nodes);
  }

  // --- header ---------------------------------------------------------------

  private button(label: string, onClick: () => void, options: { primary?: boolean; title?: string } = {}): HTMLButtonElement {
    const b = el('button', options.primary ? 'btn btn--primary' : 'btn', label);
    b.type = 'button';
    b.title = options.title ?? '';
    b.onclick = onClick;
    return b;
  }

  private renderHead(file: ResultsFile | undefined): void {
    this.head.hidden = !file;
    if (!file) {
      return;
    }
    const { uri } = file;
    const busy = file.status === 'running';
    this.head.className = `head${file.environment ? ` env env--${file.environment}` : ''}`;
    const nodes: HTMLElement[] = [
      busy
        ? this.button('Cancel', () => this.post({ type: 'cancel', uri }), { primary: true, title: 'Stop the running query' })
        : this.button('Run', () => this.post({ type: 'run', uri }), { primary: true, title: 'Run the statement at the cursor' }),
    ];
    if (!busy) {
      nodes.push(this.button('Explain', () => this.post({ type: 'explain', uri }), { title: 'Show the plan of the statement at the cursor' }));
    }
    const status = el('span', `status status--${file.status}`, STATUS_TEXT[file.status]);
    status.setAttribute('role', 'status');
    nodes.push(status);

    if (file.transaction) {
      const box = el('span', 'tx');
      box.append(el('span', 'tx__label', file.transaction === 'E' ? 'Transaction failed' : 'Transaction open'));
      if (!busy) {
        if (file.transaction === 'T') {
          box.append(this.button('Commit', () => this.post({ type: 'commit', uri })));
        }
        box.append(this.button('Roll back', () => this.post({ type: 'rollback', uri })));
      }
      nodes.push(box);
    }

    const where = el('span', 'where');
    if (file.environment) {
      where.append(el('span', 'badge', file.environment));
    }
    if (file.readOnly) {
      where.append(el('span', 'badge badge--read', 'read-only'));
    }
    where.append(el('span', 'where__name', `${file.name} → ${file.connection}`));
    where.title = `${file.name} → ${file.connection}`;
    nodes.push(where);
    this.head.replaceChildren(...nodes);
  }

  // --- results --------------------------------------------------------------

  private renderBody(file: ResultsFile | undefined): void {
    const tab = file?.tabs.find((t) => t.id === file.activeTab);
    if (!file || !tab) {
      this.body.replaceChildren(this.emptyState(file));
      return;
    }
    let entry = this.bodies.get(tab.id);
    // An error also shows the state of the connection, which is known only after the run.
    if (!entry || entry.tab !== tab || tab.kind === 'error') {
      const changedOnlyPin = entry && entry.tab.kind === 'result' && tab.kind === 'result';
      if (entry && changedOnlyPin) {
        entry.tab = tab;
        entry.node.querySelector('.bar')?.replaceWith(this.resultBar(file, tab as ResultTab & { kind: 'result' }));
      } else {
        entry?.table?.dispose();
        entry = this.createBody(file, tab);
        this.bodies.set(tab.id, entry);
      }
    }
    if (this.body.firstChild !== entry!.node || this.body.childNodes.length !== 1) {
      this.body.replaceChildren(entry!.node);
    }
  }

  private emptyState(file: ResultsFile | undefined): HTMLElement {
    const box = el('div', 'empty');
    if (!file) {
      box.append(el('p', '', 'Open a .sql file and choose “Connect this file” to run it here.'));
    } else if (file.status === 'running') {
      box.append(el('p', '', 'Running…'));
    } else if (file.status === 'cancelled') {
      box.append(el('p', '', 'The run was cancelled. Nothing more was sent to the server.'));
    } else if (file.status === 'stale') {
      box.append(
        el('p', '', 'Results are not kept when the window reloads.'),
        this.button('Run again', () => this.post({ type: 'runAgain', uri: file.uri }), { primary: true }),
      );
    } else if (file.status === 'done') {
      box.append(el('p', '', 'Done. There is no result to show.'));
    } else {
      box.append(el('p', '', 'Run the statement at the cursor with Ctrl+Enter (Cmd+Enter on macOS).'));
    }
    return box;
  }

  private createBody(file: ResultsFile, tab: ResultTab): { tab: ResultTab; node: HTMLElement; table?: TableRenderer } {
    const node = el('div', 'result');
    if (tab.kind === 'message') {
      node.append(el('pre', 'message', tab.text));
      return { tab, node };
    }
    if (tab.kind === 'error') {
      node.append(this.errorBody(file, tab));
      return { tab, node };
    }

    const { data } = tab;
    node.append(this.resultBar(file, tab));
    if (tab.truncated) {
      node.append(
        createInlineBanner({
          severity: 'info',
          message: `Only the first ${data.rows.length.toLocaleString()} rows were loaded.`,
          actionLabel: 'Load all rows',
          onAction: () => this.post({ type: 'loadAll', uri: file.uri, tab: tab.id }),
          dismissible: false,
        }),
      );
    }
    const notices = normalizeNoticesPayload(data.notices);
    if (!data.columns.length) {
      const count = data.rowCount;
      node.append(
        el('p', 'message', count === null || count === undefined ? `${data.command ?? 'Statement'} completed.` : `${data.command}: ${count.toLocaleString()} row${count === 1 ? '' : 's'}.`),
      );
      if (notices.length) {
        node.append(renderNoticesPanel(notices));
      }
      return { tab, node };
    }
    if (notices.length) {
      const details = el('details', 'notices');
      details.append(el('summary', '', `${notices.length} notice${notices.length === 1 ? '' : 's'} from PostgreSQL`), renderNoticesPanel(notices));
      node.append(details);
    }
    if (data.columns.length === 1 && data.columns[0] === 'QUERY PLAN') {
      const lines = data.rows.map((r) => (typeof r['QUERY PLAN'] === 'string' ? r['QUERY PLAN'] : JSON.stringify(r['QUERY PLAN'], null, 2)));
      node.append(el('pre', 'message plan', lines.join('\n')));
      return { tab, node };
    }
    if (!data.rows.length) {
      node.append(el('p', 'message', `No rows. Columns: ${data.columns.join(', ')}`));
      return { tab, node };
    }
    const grid = el('div', 'grid');
    node.append(grid);
    const table = new TableRenderer(grid);
    // After the node is in the page, so that the grid can measure itself.
    requestAnimationFrame(() =>
      table.render({
        columns: data.columns,
        rows: data.rows,
        originalRows: data.rows,
        columnTypes: data.columnTypes,
        byteaDisplayFormat: data.byteaDisplayFormat,
        readOnly: true,
      }),
    );
    return { tab, node, table };
  }

  private resultBar(file: ResultsFile, tab: ResultTab & { kind: 'result' }): HTMLElement {
    const { data } = tab;
    const bar = el('div', 'bar');
    const ms = Math.round((data.executionTime ?? 0) * 1000);
    const time = ms >= 1000 ? `${(ms / 1000).toFixed(2)} s` : `${ms} ms`;
    const rows = data.columns.length ? `${data.rows.length.toLocaleString()} row${data.rows.length === 1 ? '' : 's'} · ` : '';
    bar.append(el('span', 'bar__stats', rows + time));
    const query = el('code', 'bar__query', (data.exportQuery ?? data.query ?? '').replace(/\s+/g, ' ').slice(0, 300));
    query.title = data.exportQuery ?? data.query ?? '';
    bar.append(query);
    const pin = this.button(tab.pinned ? 'Unpin' : 'Pin', () => this.post({ type: 'pin', uri: file.uri, tab: tab.id }), {
      title: 'A pinned result stays when you run again',
    });
    pin.setAttribute('aria-pressed', String(tab.pinned));
    bar.append(pin);
    if (data.columns.length) {
      const select = el('select', 'btn');
      select.setAttribute('aria-label', 'Export');
      select.append(new Option('Export', ''), ...EXPORTS.map(([value, label]) => new Option(label, value)));
      select.onchange = () => {
        const format = select.value;
        select.value = '';
        if (format) {
          this.post({ type: 'export', uri: file.uri, tab: tab.id, format });
        }
      };
      bar.append(select);
    }
    return bar;
  }

  private errorBody(file: ResultsFile, tab: ResultTab & { kind: 'error' }): HTMLElement {
    const { data } = tab;
    const box = el('div', 'nx-banner nx-banner--error nx-banner--panel error');
    box.setAttribute('role', 'alert');
    box.append(el('pre', 'error__text', data.errorCode ? `ERROR ${data.errorCode}: ${data.error}` : data.error));
    const more: Array<[string, string | undefined]> = [
      ['Detail', data.errorDetail],
      ['Hint', data.errorHint],
      ['', data.errorExplanation],
    ];
    for (const [label, text] of more) {
      if (text) {
        box.append(el('p', 'error__more', label ? `${label}: ${text}` : text));
      }
    }
    if (file.status === 'lost') {
      box.append(el('p', 'error__more', 'Session settings and temporary tables are gone, and an open transaction was rolled back. The next run connects again.'));
    }
    if (tab.canJump) {
      box.append(
        this.button(data.errorOffset === undefined ? 'Go to statement' : 'Go to error', () =>
          this.post({ type: 'jump', uri: file.uri, tab: tab.id }),
        ),
      );
    }
    return box;
  }
}

declare function acquireVsCodeApi(): VsCodeApi;

if (typeof acquireVsCodeApi === 'function') {
  const api = acquireVsCodeApi();
  const app = new ResultsApp(document.getElementById('root')!, api);
  window.addEventListener('message', (event) => app.receive(event.data as ToResultsView));
  api.postMessage({ type: 'ready' });
}
