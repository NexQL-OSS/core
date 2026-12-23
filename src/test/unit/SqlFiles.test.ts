import { expect } from 'chai';
import * as fs from 'fs';
import { JSDOM } from 'jsdom';
import * as path from 'path';
import { SqlFileBindings, canConnectSqlFile } from '../../features/sqlFile/SqlFileBinding';
import { SqlFileCodeLensProvider } from '../../features/sqlFile/SqlFileCodeLens';
import { exactFileSelector } from '../../features/sqlFile/register';
import type { FromResultsView, ResultsFile, ResultTab } from '../../features/sqlFile/resultsModel';
import { appendLimit } from '../../providers/kernel/statementHelpers';

const uri = (p: string, scheme = 'file'): any => ({ scheme, path: p, fsPath: p, toString: () => `${scheme}:${p}` });
const memento = (data: Record<string, any> = {}): any => ({
  data,
  get: (k: string) => data[k],
  update: async (k: string, v: any) => void (data[k] = v),
});

describe('SQL file binding', () => {
  it('survives a reload, and forgets untitled files', async () => {
    const state = memento();
    const first = new SqlFileBindings(state);
    await first.set(uri('/a.sql'), { connectionId: '1', database: 'x' });
    await first.set(uri('Untitled-1', 'untitled'), { connectionId: '1', database: 'x' });
    const second = new SqlFileBindings(state);
    expect(second.get(uri('/a.sql'))).to.deep.equal({ connectionId: '1', database: 'x' });
    expect(second.get(uri('Untitled-1', 'untitled'))).to.equal(undefined);
  });

  it('follows a renamed folder, but not one that only starts with the same name', async () => {
    const bindings = new SqlFileBindings(memento());
    await bindings.set(uri('/db/a.sql'), { connectionId: '1', database: 'x' });
    await bindings.set(uri('/db2/a.sql'), { connectionId: '2', database: 'x' });
    const moved = await bindings.rename(uri('/db'), uri('/sql'));
    expect(moved).to.have.length(1);
    expect(bindings.get(uri('/sql/a.sql'))?.connectionId).to.equal('1');
    expect(bindings.get(uri('/db/a.sql'))).to.equal(undefined);
    expect(bindings.get(uri('/db2/a.sql'))?.connectionId).to.equal('2');
    await bindings.deleteTree(uri('/db2'));
    expect(bindings.get(uri('/db2/a.sql'))).to.equal(undefined);
  });

  it('is offered for .sql files of any language id, never for notebooks, views or Query Studio', () => {
    const can = (p: string, languageId: string, scheme = 'file') => canConnectSqlFile({ uri: uri(p, scheme), languageId });
    expect(can('/a.sql', 'sql')).to.equal(true);
    expect(can('/a.SQL', 'plsql')).to.equal(true);
    expect(can('Untitled-1', 'sql', 'untitled')).to.equal(true);
    expect(can('/a.txt', 'plaintext')).to.equal(false);
    expect(can('/n.pgsql', 'sql', 'vscode-notebook-cell')).to.equal(false);
    expect(can('/a.sql', 'sql', 'nexql-ddl')).to.equal(false);
    expect(can('/x/query-studio/c/query.sql', 'sql')).to.equal(false);
  });

  it('shows no "Run" in a file that is not connected', () => {
    const document: any = { uri: uri('/a.sql'), getText: () => 'SELECT 1;' };
    expect(new SqlFileCodeLensProvider().provideCodeLenses(document)).to.deep.equal([]);
  });

  it('selects a file by its literal path, whatever characters it has', () => {
    const [exact, loose] = exactFileSelector(uri('/w/a [1]{x}*.sql'));
    expect(exact.pattern).to.equal('/w/a [1]{x}*.sql');
    expect(loose.pattern).to.equal('/w/a ?1??x??.sql');
  });
});

describe('manifest: files that are not connected', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, '../../../package.json'), 'utf8'));
  const contributes = manifest.contributes;

  it('keeps its own settings, keys and language for .sql files', () => {
    expect(contributes.configurationDefaults).to.not.have.property('[sql]');
    expect(contributes.languages.flatMap((l: any) => l.extensions)).to.not.include('.sql');
    expect(contributes.languages.map((l: any) => l.id)).to.not.include('sql');
    for (const key of contributes.keybindings) {
      expect(key.when ?? '', key.command).to.not.match(/editorLangId == sql\b/);
    }
  });

  it('runs and offers title buttons only in connected files', () => {
    const own = (c: string) => c.startsWith('postgres-explorer.sqlFile.');
    const bound = /^nexql\.sqlFileBound\b/;
    expect(contributes.keybindings.filter((k: any) => own(k.command))).to.have.length(1);
    for (const entry of [...contributes.keybindings, ...contributes.menus['editor/title']].filter((k: any) => own(k.command))) {
      expect(entry.when, entry.command).to.match(bound);
    }
    expect(contributes.views['nexql-results'][0].when).to.equal('nexql.sqlResultsVisible');
  });
});

describe('automatic limit', () => {
  it('goes before a trailing comment and semicolon', () => {
    expect(appendLimit('SELECT 1 FROM t; -- all', 5)).to.equal('SELECT 1 FROM t LIMIT 5; -- all');
    expect(appendLimit("SELECT 'a'", 5)).to.equal("SELECT 'a' LIMIT 5");
  });
  it('leaves statements alone that limit themselves or create a table', () => {
    for (const sql of ['SELECT 1 LIMIT ALL', 'SELECT 1 FETCH FIRST ROW ONLY', 'SELECT * INTO x FROM t', 'UPDATE t SET a = 1', 'WITH x AS (SELECT 1) SELECT 1']) {
      expect(appendLimit(sql, 5)).to.equal(sql);
    }
  });
  it('ignores words inside strings, names and subqueries', () => {
    for (const sql of ["SELECT 'limit 3'", 'SELECT "limit" FROM t', 'SELECT * FROM (SELECT 1 LIMIT 3) x']) {
      expect(appendLimit(sql, 5)).to.equal(`${sql} LIMIT 5`);
    }
  });
});

describe('SQL results view', () => {
  const saved: Record<string, any> = {};
  let sent: FromResultsView[];
  let app: any;
  let root: HTMLElement;

  const file = (patch: Partial<ResultsFile> = {}): ResultsFile => ({
    uri: 'file:/a.sql', name: 'a.sql', connection: 'Shop / db', environment: 'production', readOnly: false,
    status: 'done', tabs: [], notShown: 0, ...patch,
  });
  const result = (id: string, data: any = {}, more: any = {}): ResultTab =>
    ({ id, label: 'SELECT', pinned: false, kind: 'result', truncated: false, data: { rows: [], columns: [], ...data }, ...more }) as ResultTab;
  const show = (f: ResultsFile, ...others: ResultsFile[]) => app.receive({ type: 'files', files: [f, ...others], active: f.uri });
  const button = (label: string) => [...root.querySelectorAll('button')].find((b) => b.textContent === label)!;

  beforeEach(() => {
    const dom = new JSDOM('<!DOCTYPE html><html><body><main id="root"></main></body></html>', { pretendToBeVisual: true });
    for (const [name, value] of Object.entries({
      window: dom.window, document: dom.window.document, Option: dom.window.Option,
      requestAnimationFrame: (cb: () => void) => cb(),
      IntersectionObserver: class { observe() {} disconnect() {} },
    })) {
      saved[name] = (global as any)[name];
      (global as any)[name] = value;
    }
    sent = [];
    root = dom.window.document.getElementById('root')!;
    const { ResultsApp } = require('../../ui/sql-results/main');
    app = new ResultsApp(root, { postMessage: (m: FromResultsView) => sent.push(m) });
  });
  afterEach(() => Object.assign(global, saved));

  it('always shows the file, connection, environment and read-only mode', () => {
    show(file({ readOnly: true }));
    const head = root.querySelector('.head')!;
    expect(head.textContent).to.contain('a.sql → Shop / db').and.contain('production').and.contain('read-only');
    expect(head.className).to.contain('env--production');
  });

  it('designs every state', () => {
    for (const [status, text] of [
      ['running', 'Running…'], ['cancelled', 'The run was cancelled'], ['stale', 'Run again'], ['idle', 'Ctrl+Enter'], ['done', 'no result to show'],
    ] as const) {
      show(file({ status }));
      expect(root.querySelector('.body')!.textContent, status).to.contain(text);
    }
    show(file({ activeTab: '1', tabs: [result('1', { columns: ['a', 'b'] })] }));
    expect(root.querySelector('.body')!.textContent).to.contain('No rows. Columns: a, b');
    show(file({ activeTab: '2', tabs: [result('2', { command: 'DELETE', rowCount: 3 })] }));
    expect(root.querySelector('.body')!.textContent).to.contain('DELETE: 3 rows.');
  });

  it('shows an error as text, with detail, hint and a way to it, and explains a lost connection', () => {
    const error: any = {
      id: '1', label: 'Error', pinned: false, kind: 'error', canJump: true,
      data: { error: '<img src=x>', errorCode: '42P01', errorDetail: 'D', errorHint: 'H', errorOffset: 3 },
    };
    show(file({ status: 'failed', activeTab: '1', tabs: [error] }));
    expect(root.querySelector('img')).to.equal(null);
    expect(root.querySelector('[role=alert]')!.textContent).to.contain('ERROR 42P01: <img src=x>').and.contain('Detail: D').and.contain('Hint: H');
    button('Go to error').click();
    expect(sent).to.deep.equal([{ type: 'jump', uri: 'file:/a.sql', tab: '1' }]);
    const { tabs: _tabs, ...rest } = file({ status: 'lost', activeTab: '1' });
    app.receive({ type: 'file', file: rest, tabIds: ['1'] });
    expect(root.querySelector('[role=alert]')!.textContent).to.contain('The next run connects again');
  });

  it('offers commit only while the transaction is healthy', () => {
    show(file({ transaction: 'T' }));
    button('Commit').click();
    button('Roll back').click();
    expect(sent.map((m) => m.type)).to.deep.equal(['commit', 'rollback']);
    show(file({ transaction: 'E' }));
    expect(button('Commit')).to.equal(undefined);
    show(file({ transaction: 'T', status: 'running' }));
    expect(button('Roll back')).to.equal(undefined);
  });

  it('says how many results are not kept, and marks a cut-off one', () => {
    show(file({ notShown: 3, activeTab: '1', tabs: [result('1', { columns: ['a'], rows: [{ a: 1 }] }, { truncated: true })] }));
    expect(root.querySelector('.tabs')!.textContent).to.contain('3 earlier results not kept');
    button('Load all rows').click();
    expect(sent[0]).to.deep.equal({ type: 'loadAll', uri: 'file:/a.sql', tab: '1' });
  });

  it('cells cannot be edited', () => {
    show(file({ activeTab: '1', tabs: [result('1', { columns: ['a'], rows: [{ a: 'v' }] })] }));
    const cell = [...root.querySelectorAll('td')].find((td) => td.textContent === 'v')!;
    cell.dispatchEvent(new (global as any).window.MouseEvent('dblclick', { bubbles: true }));
    expect(root.querySelector('td input, td textarea')).to.equal(null);
  });

  it('keeps one tab stop per strip and moves with the arrow keys', () => {
    show(file({ activeTab: '1', tabs: [result('1'), result('2')] }));
    const tabs = () => [...root.querySelectorAll<HTMLElement>('.tabs [role=tab]')];
    expect(tabs().map((t) => t.tabIndex)).to.deep.equal([0, -1]);
    tabs()[0].dispatchEvent(new (global as any).window.KeyboardEvent('keydown', { key: 'ArrowRight' }));
    expect(tabs().map((t) => t.getAttribute('aria-selected'))).to.deep.equal(['false', 'true']);
    expect(sent[0]).to.deep.include({ type: 'selectTab', tab: '2' });
  });
});
