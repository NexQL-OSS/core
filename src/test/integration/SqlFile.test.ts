import { expect } from 'chai';
import * as sinon from 'sinon';
import * as vscode from 'vscode';
import * as picker from '../../commands/connectionPicker';
import { SqlFileController } from '../../features/sqlFile/SqlFileController';
import { SqlResultsView } from '../../features/sqlFile/SqlResultsView';
import type { FromResultsView, ResultsFile, ToResultsView } from '../../features/sqlFile/resultsModel';
import { getSqlFileConnection } from '../../lib/sqlFileRegistry';
import { ConnectionManager } from '../../services/ConnectionManager';
import { QueryHistoryService } from '../../services/QueryHistoryService';
import { SecretStorageService } from '../../services/SecretStorageService';
import { ConnectionUtils } from '../../utils/connectionUtils';

/** `.sql` files from the command to the results view, on a real server. Only VS Code is faked. */
describe('SQL files', function () {
  this.timeout(30_000);
  const { DB_HOST = 'localhost', DB_PORT = '5432', DB_USER = 'testuser', DB_PASSWORD = 'testpass', DB_NAME = 'testdb' } = process.env;
  let sandbox: sinon.SinonSandbox;
  let connection: any;
  let state: Map<string, any>;
  let documents: any[];
  let context: any;
  let controller: SqlFileController;
  let results: SqlResultsView;
  let view: Record<string, ResultsFile>;
  let send: (message: FromResultsView) => void;
  let warn: sinon.SinonStub;
  let info: sinon.SinonStub;
  let error: sinon.SinonStub;
  let closed: (d: any) => void;
  let renamed: (e: any) => Promise<void>;
  let other: any;
  let configured: (e: any) => void;

  const uri = (path: string): any => ({ scheme: 'file', path, fsPath: path, toString: () => `file://${path}` });

  function openEditor(path: string, text: string, languageId = 'sql'): any {
    const u = uri(path);
    const document = {
      uri: u,
      languageId,
      getText: () => text,
      offsetAt: (p: any) => p.offset,
      positionAt: (offset: number) => ({ offset, line: text.slice(0, offset).split('\n').length - 1 }),
    };
    const at = (offset: number) => ({ offset });
    const editor: any = { document, selection: { start: at(0), end: at(0), isEmpty: true }, revealRange: () => undefined };
    editor.select = (start: number, end = start) => {
      editor.selection = { start: at(start), end: at(end), isEmpty: start === end };
    };
    editor.type = (next: string) => {
      text = next;
    };
    documents.push(document);
    (vscode.window as any).activeTextEditor = editor;
    (vscode.window as any).visibleTextEditors = [editor];
    return editor;
  }

  function closeFile(path: string): Promise<void> {
    const at = documents.findIndex((d) => d.uri.path === path);
    const [document] = documents.splice(at, 1);
    closed(document);
    return new Promise((r) => setTimeout(r, 700));
  }

  /** Applies messages to a copy, as the real view does, so that a missing message is noticed. */
  function applyMessage(m: ToResultsView): void {
    if (m.type === 'files') {
      view = Object.fromEntries(m.files.map((f) => [f.uri, structuredClone(f)]));
    } else if (m.type === 'file') {
      const tabs = view[m.file.uri]?.tabs ?? [];
      view[m.file.uri] = { ...m.file, tabs: m.tabIds.map((id) => tabs.find((t) => t.id === id)!) };
    } else if (m.type === 'tab') {
      const tabs = view[m.uri].tabs;
      const i = tabs.findIndex((t) => t?.id === m.tab.id);
      tabs[i < 0 ? tabs.length : i] = structuredClone(m.tab);
    }
  }

  const file = (path = '/w/a.sql'): ResultsFile => view[`file://${path}`];
  const shown = (path?: string): any => file(path).tabs.find((t) => t.id === file(path).activeTab);
  const until = async (check: () => boolean): Promise<void> => {
    for (let i = 0; i < 300 && !check(); i++) {
      await new Promise((r) => setTimeout(r, 20));
    }
    expect(check(), 'timed out').to.equal(true);
  };

  function start(): void {
    controller = new SqlFileController(context, results);
  }

  beforeEach(async () => {
    sandbox = sinon.createSandbox();
    connection = { id: 'c1', name: 'Local', host: DB_HOST, port: Number(DB_PORT), username: DB_USER, database: DB_NAME, sslmode: 'disable' };
    state = new Map();
    documents = [];
    view = {};
    const memento = {
      get: (k: string, d?: unknown) => (state.has(k) ? structuredClone(state.get(k)) : d),
      update: async (k: string, v: unknown) => void state.set(k, structuredClone(v)),
    };
    context = { workspaceState: memento, globalState: memento, subscriptions: [], extensionUri: uri('/ext') };
    sandbox.stub(ConnectionUtils, 'getConnections').callsFake(() => [{ ...connection }]);
    sandbox.stub(SecretStorageService, 'getInstance').returns({ getPassword: async () => DB_PASSWORD } as never);
    sandbox.stub(QueryHistoryService, 'getInstance').returns({ add: () => undefined } as never);
    sandbox.stub(picker, 'pickSavedConnectionAndDatabase').callsFake(async () => ({ connection, databaseName: DB_NAME }));

    const window = vscode.window as any;
    const workspace = vscode.workspace as any;
    warn = sandbox.stub(window, 'showWarningMessage').resolves(undefined);
    info = sandbox.stub(window, 'showInformationMessage').resolves(undefined);
    error = sandbox.stub(window, 'showErrorMessage').resolves(undefined);
    const noop = () => ({ dispose: () => undefined });
    const add = (target: any, name: string, value: unknown) => {
      if (name in target) {
        sandbox.stub(target, name).value(value);
      } else {
        target[name] = value;
      }
    };
    add(window, 'registerWebviewViewProvider', noop);
    add(window, 'showTextDocument', async (d: any) => {
      const u = d.uri ?? d;
      if (!documents.some((x) => x.uri.toString() === u.toString())) {
        documents.push({ uri: u, languageId: 'sql', getText: () => '' });
      }
      return window.visibleTextEditors.find((e: any) => e.document.uri.toString() === u.toString()) ?? { document: { uri: u } };
    });
    add(workspace, 'textDocuments', documents);
    add(workspace, 'openTextDocument', async (u: any) => documents.find((d) => d.uri.toString() === u.toString()));
    add(workspace, 'onDidOpenTextDocument', noop);
    add(workspace, 'onDidChangeConfiguration', (cb: any) => ((configured = cb), noop()));
    add(workspace, 'getWorkspaceFolder', () => undefined);
    add(workspace, 'onDidDeleteFiles', noop);
    add(workspace, 'onDidCloseTextDocument', (cb: any) => ((closed = cb), noop()));
    add(workspace, 'onDidRenameFiles', (cb: any) => ((renamed = cb), noop()));
    add(vscode.Uri as any, 'parse', (s: string) => uri(s.replace('file://', '')));
    sandbox.stub(vscode.Uri as any, 'joinPath').callsFake((...args: any[]) => uri(args.map((a) => a.path ?? a).join('/')));

    (ConnectionManager as any).instance = undefined;
    results = SqlResultsView.getInstance(context);
    results.resolveWebviewView({
      show: () => undefined,
      onDidDispose: noop,
      webview: {
        asWebviewUri: (u: any) => u,
        onDidReceiveMessage: (cb: any) => ((send = cb), noop()),
        postMessage: async (m: ToResultsView) => applyMessage(JSON.parse(JSON.stringify(m))),
      },
    } as any);
    send({ type: 'ready' });
    start();

    const { Client } = require('pg');
    other = new Client({ host: DB_HOST, port: Number(DB_PORT), user: DB_USER, password: DB_PASSWORD, database: DB_NAME });
    await other.connect();
    await other.query('DROP TABLE IF EXISTS sqlfile_t; CREATE TABLE sqlfile_t(id int PRIMARY KEY); INSERT INTO sqlfile_t SELECT generate_series(1, 1200)');
  });

  afterEach(async () => {
    controller.dispose();
    results.dispose();
    await ConnectionManager.getInstance().closeAll();
    (ConnectionManager as any).instance = undefined;
    await other.query('DROP TABLE IF EXISTS sqlfile_t').catch(() => undefined);
    await other.end();
    (vscode.window as any).activeTextEditor = undefined;
    sandbox.restore();
  });

  const count = async (): Promise<number> => (await other.query('SELECT count(*)::int AS n FROM sqlfile_t')).rows[0].n;

  it('does nothing until the file is connected, then runs the statement at the cursor', async () => {
    const editor = openEditor('/w/a.sql', 'SELECT 1 AS one;\nSELECT 2 AS two;');
    expect(getSqlFileConnection(editor.document.uri)).to.equal(undefined);
    expect(view).to.deep.equal({});
    await controller.connect();
    expect(getSqlFileConnection(editor.document.uri)).to.deep.equal({ connectionId: 'c1', database: DB_NAME });
    editor.select(20);
    await controller.run();
    expect(file().status).to.equal('done');
    expect(file().tabs).to.have.length(1);
    expect(shown().data.rows).to.deep.equal([{ two: 2 }]);
    expect(editor.document.languageId).to.equal('sql');
  });

  it('shows one result per statement, keeps ten and pinned ones, and never drops an error for a result', async () => {
    const lines = Array.from({ length: 12 }, (_, i) => (i === 1 ? 'SELECT nope;' : `SELECT ${i} AS n;`));
    openEditor('/w/a.sql', 'SELECT 99 AS kept;');
    await controller.connect();
    await controller.run();
    send({ type: 'pin', uri: file().uri, tab: file().tabs[0].id });
    (vscode.window as any).activeTextEditor.type(lines.join('\n'));
    await controller.runAll();
    expect(file().status).to.equal('failed');
    expect(file().tabs[0].pinned).to.equal(true);
    expect((file().tabs[0] as any).data.rows).to.deep.equal([{ kept: 99 }]);
    expect(file().tabs).to.have.length(11);
    expect(file().notShown).to.equal(3);
    expect(shown().kind).to.equal('error');
  });

  it('refuses files with psql commands, but runs a selection without one', async () => {
    const editor = openEditor('/w/a.sql', '\\connect other\nSELECT 1 AS one;');
    await controller.connect();
    editor.select(18);
    await controller.run();
    await controller.runAll();
    expect(warn.callCount).to.equal(2);
    expect(warn.firstCall.args[0]).to.contain('psql commands are not supported: \\connect in line 1');
    editor.select(15, 31);
    await controller.run();
    expect(shown().data.rows).to.deep.equal([{ one: 1 }]);
  });

  it('knows a typed BEGIN, and rolls back or commits from the results view', async () => {
    const editor = openEditor('/w/a.sql', 'BEGIN;\nDELETE FROM sqlfile_t WHERE id = 1;');
    await controller.connect();
    warn.resolves('Execute');
    await controller.run();
    expect(file().transaction).to.equal('T');
    editor.select(10);
    await controller.run();
    expect(await count(), 'not committed yet').to.equal(1200);
    send({ type: 'rollback', uri: file().uri });
    await until(() => file().transaction === undefined);
    expect(await count()).to.equal(1200);

    await controller.runAll();
    send({ type: 'commit', uri: file().uri });
    await until(() => file().transaction === undefined);
    expect(await count()).to.equal(1199);
  });

  it('asks before the session of a closed file ends with an open transaction', async () => {
    openEditor('/w/a.sql', 'BEGIN; INSERT INTO sqlfile_t VALUES (5000);');
    await controller.connect();
    warn.resolves('Execute');
    await controller.runAll();
    warn.resetHistory();
    warn.resolves(undefined);
    await closeFile('/w/a.sql');
    expect(warn.firstCall.args[0]).to.contain('open transaction');
    expect(file().transaction, 'still open, the file comes back').to.equal('T');
    warn.resolves('Commit');
    await closeFile('/w/a.sql');
    expect(await count()).to.equal(1201);
    expect(file().transaction).to.equal(undefined);
  });

  it('a renamed or moved file keeps its connection and its open transaction', async () => {
    openEditor('/w/dir/a.sql', 'BEGIN;');
    await controller.connect();
    await controller.run();
    documents.splice(0, 1);
    openEditor('/w/new/a.sql', 'SELECT 1;');
    await renamed({ files: [{ oldUri: uri('/w/dir'), newUri: uri('/w/new') }] });
    closed({ uri: uri('/w/dir/a.sql') });
    await new Promise((r) => setTimeout(r, 700));
    expect(warn.called).to.equal(false);
    expect(getSqlFileConnection(uri('/w/dir/a.sql'))).to.equal(undefined);
    expect(getSqlFileConnection(uri('/w/new/a.sql'))?.connectionId).to.equal('c1');
    expect(file('/w/new/a.sql').transaction).to.equal('T');
    await controller.run();
    expect(file('/w/new/a.sql').transaction).to.equal('T');
  });

  it('read-only mode refuses writes, and production asks before Run All', async () => {
    openEditor('/w/a.sql', 'DELETE FROM sqlfile_t;');
    await controller.connect();
    connection.readOnlyMode = true;
    await controller.run();
    expect(shown().data.error).to.contain('read-only');
    expect(file().readOnly).to.equal(true);
    connection.readOnlyMode = false;
    connection.environment = 'production';
    (vscode.window as any).activeTextEditor.type('SELECT 1;');
    await controller.runAll();
    expect(warn.lastCall.args[0]).to.contain('PRODUCTION');
    expect(file().status).to.equal('cancelled');
    expect(await count()).to.equal(1200);
    // EXPLAIN ANALYZE runs the statement.
    connection.readOnlyMode = true;
    (vscode.window as any).activeTextEditor.type('DELETE FROM sqlfile_t;');
    await controller.explain(undefined, true);
    expect(shown().data.error).to.contain('read-only');
    await controller.explain();
    expect(await count()).to.equal(1200);
  });

  it('explains one statement only, so that nothing behind it runs', async () => {
    const sql = 'SELECT 1; INSERT INTO sqlfile_t VALUES (7000);';
    const editor = openEditor('/w/a.sql', sql);
    await controller.connect();
    warn.resolves('Execute');
    editor.select(0, sql.length);
    await controller.explain();
    await controller.explain(undefined, true);
    expect(info.callCount).to.equal(2);
    expect(await count()).to.equal(1200);
    editor.select(0);
    await controller.explain();
    expect(shown().data.rows[0]['QUERY PLAN']).to.contain('Result');
  });

  it('pressing the key twice runs the statement once', async () => {
    openEditor('/w/a.sql', 'INSERT INTO sqlfile_t VALUES (8000);');
    await controller.connect();
    warn.resolves('Execute');
    await Promise.all([controller.run(), controller.run()]);
    expect(file().status).to.equal('done');
    expect(file().tabs).to.have.length(1);
    expect(await count()).to.equal(1201);
  });

  it('the header follows the environment and access mode of the connection', async () => {
    openEditor('/w/a.sql', 'SELECT 1;');
    await controller.connect();
    Object.assign(connection, { environment: 'production', readOnlyMode: true });
    configured({ affectsConfiguration: (k: string) => k === 'postgresExplorer.connections' });
    expect([file().environment, file().readOnly]).to.deep.equal(['production', true]);
  });

  it('cancels a running query and allows only one at a time', async () => {
    openEditor('/w/a.sql', 'SELECT pg_sleep(20);');
    await controller.connect();
    const running = controller.run();
    await until(() => file()?.status === 'running');
    await controller.run();
    expect(info.lastCall.args[0]).to.contain('already running');
    await new Promise((r) => setTimeout(r, 400));
    send({ type: 'cancel', uri: file().uri });
    await running;
    expect(file().status).to.equal('cancelled');
  });

  it('says so when the connection is lost, and connects again on the next run', async () => {
    const editor = openEditor('/w/a.sql', 'BEGIN;\nSELECT pg_backend_pid() AS pid;');
    await controller.connect();
    await controller.run();
    editor.select(10);
    await controller.run();
    const { pid } = shown().data.rows[0];
    await other.query('SELECT pg_terminate_backend($1)', [pid]);
    await until(() => file().status === 'lost');
    expect(file().transaction).to.equal(undefined);
    expect(warn.lastCall.args[0]).to.contain('rolled back by the server');
    await controller.run();
    expect(file().status).to.equal('done');
    expect(shown().data.rows[0].pid).to.not.equal(pid);
  });

  it('marks a cut-off result, and loads all rows on request', async () => {
    openEditor('/w/a.sql', 'SELECT * FROM sqlfile_t');
    await controller.connect();
    await controller.run();
    expect(shown().truncated).to.equal(true);
    expect(shown().data.rows).to.have.length(1000);
    expect(shown().data.tableInfo, 'no inline edit').to.equal(undefined);
    send({ type: 'loadAll', uri: file().uri, tab: shown().id });
    await until(() => file().status === 'done' && shown()?.data.rows.length === 1200);
    expect(shown().truncated).to.equal(false);
  });

  it('jumps to an error, also after lines were added above, and for EXPLAIN', async () => {
    const sql = 'SELECT 1;\n\nSELECT nope FROM sqlfile_t;';
    const editor = openEditor('/w/a.sql', sql);
    editor.select(15);
    await controller.connect();
    for (const run of [() => controller.run(), () => controller.explain()]) {
      await run();
      editor.type(`-- new line\n${sql}`);
      (vscode as any).Selection = class { constructor(public start: any) {} };
      (vscode as any).TextEditorRevealType = {};
      send({ type: 'jump', uri: file().uri, tab: shown().id });
      await until(() => editor.selection.start.offset !== 15);
      expect(editor.document.getText().slice(editor.selection.start.offset)).to.match(/^nope/);
      editor.type(sql);
      editor.select(15);
    }
  });

  it('offers "Run again" after a reload, without old rows', async () => {
    openEditor('/w/a.sql', 'SELECT 7 AS seven;');
    await controller.connect();
    await controller.run();
    expect(JSON.stringify([...state])).to.not.contain('"seven":7');
    controller.dispose();
    results.remove(uri('/w/a.sql'));
    start();
    expect(file().status).to.equal('stale');
    expect(file().tabs).to.deep.equal([]);
    send({ type: 'runAgain', uri: file().uri });
    await until(() => file().status === 'done');
    expect(shown().data.rows).to.deep.equal([{ seven: 7 }]);
  });

  it('disconnecting ends the session', async () => {
    openEditor('/w/a.sql', 'SELECT pg_backend_pid() AS pid;');
    await controller.connect();
    await controller.run();
    const { pid } = shown().data.rows[0];
    await controller.disconnect();
    expect(getSqlFileConnection(uri('/w/a.sql'))).to.equal(undefined);
    expect(file()).to.equal(undefined);
    await new Promise((r) => setTimeout(r, 100));
    expect((await other.query('SELECT 1 FROM pg_stat_activity WHERE pid = $1', [pid])).rows).to.have.length(0);
    expect(error.called).to.equal(false);
  });
});
