import { expect } from 'chai';
import * as sinon from 'sinon';
import * as vscode from 'vscode';
import { ConnectionManager } from '../../services/ConnectionManager';
import { ErrorService } from '../../services/ErrorService';
import { QueryExecutionService } from '../../services/QueryExecutionService';
import { QueryHistoryService } from '../../services/QueryHistoryService';
import { SecretStorageService } from '../../services/SecretStorageService';
import { getServerTransactionStatus } from '../../services/execution/transactionStatus';
import type { ExecuteQueryRequest, ExecuteQueryResult } from '../../services/execution/queryExecutionTypes';
import { ConnectionUtils } from '../../utils/connectionUtils';

/** The execution path that Query Studio and `.sql` files use, on a real server. */
describe('Query execution', function () {
  this.timeout(30_000);
  const { DB_HOST = 'localhost', DB_PORT = '5432', DB_USER = 'testuser', DB_PASSWORD = 'testpass', DB_NAME = 'testdb' } = process.env;
  const KEY = 'file:///work/a.sql';
  let sandbox: sinon.SinonSandbox;
  let connection: any;
  let warn: sinon.SinonStub;
  let manager: ConnectionManager;

  const run = (sql: string, options: ExecuteQueryRequest['options'] = {}): Promise<ExecuteQueryResult> =>
    QueryExecutionService.getInstance().executeQuery({
      sessionKey: KEY,
      executionKey: KEY,
      sql,
      metadata: { connectionId: connection.id, databaseName: DB_NAME } as never,
      options,
    });
  const session = () => manager.getSessionClient({ ...connection, database: DB_NAME }, KEY);
  const rows = (r: ExecuteQueryResult): any[] => (r.outputs.find((o) => o.kind === 'result') as any)?.data.rows;
  const error = (r: ExecuteQueryResult): any => (r.outputs.find((o) => o.kind === 'error') as any)?.data;

  beforeEach(async () => {
    sandbox = sinon.createSandbox();
    connection = { id: 'exec-test', name: 'exec', host: DB_HOST, port: Number(DB_PORT), username: DB_USER, database: DB_NAME, sslmode: 'disable' };
    sandbox.stub(ConnectionUtils, 'getConnections').callsFake(() => [{ ...connection }]);
    sandbox.stub(SecretStorageService, 'getInstance').returns({ getPassword: async () => DB_PASSWORD } as never);
    sandbox.stub(QueryHistoryService, 'getInstance').returns({ add: () => undefined } as never);
    sandbox.stub(ErrorService.getInstance(), 'handleCommandError').rejects(new Error('cancel failed'));
    warn = sandbox.stub(vscode.window, 'showWarningMessage').resolves(undefined);
    (ConnectionManager as any).instance = undefined;
    manager = ConnectionManager.getInstance();
    await (await session()).query('DROP TABLE IF EXISTS exec_t; CREATE TABLE exec_t(id int PRIMARY KEY, cancelled_by text); INSERT INTO exec_t SELECT g FROM generate_series(1, 1500) g');
  });

  afterEach(async () => {
    await (await session()).query('ROLLBACK; DROP TABLE IF EXISTS exec_t').catch(() => undefined);
    await manager.closeAll();
    (ConnectionManager as any).instance = undefined;
    sandbox.restore();
  });

  it('cancel stops the running statement', async () => {
    const started = Date.now();
    const running = run('SELECT pg_sleep(20)');
    while (!QueryExecutionService.getInFlightMap().get(KEY)?.backendPid) {
      await new Promise((r) => setTimeout(r, 20));
    }
    await new Promise((r) => setTimeout(r, 200));
    await QueryExecutionService.cancelInFlight(KEY);
    const result = await running;
    expect(result.cancelled).to.equal(true);
    expect(Date.now() - started).to.be.lessThan(5_000);
  });

  it('a SELECT does not commit a transaction that was started with BEGIN', async () => {
    await run('BEGIN');
    await (await session()).query('DELETE FROM exec_t WHERE id = 1');
    const result = await run('SELECT * FROM exec_t');
    expect(result.success).to.equal(true);
    expect(getServerTransactionStatus(await session())).to.equal('T');
    await run('ROLLBACK');
    expect(rows(await run('SELECT count(*)::int AS n FROM exec_t'))[0].n).to.equal(1500);
  });

  it('a SELECT from a function does not abort the open transaction', async () => {
    await run('BEGIN');
    expect((await run('SELECT * FROM generate_series(1, 3)')).success).to.equal(true);
    expect(getServerTransactionStatus(await session())).to.equal('T');
    expect((await run('SELECT 1 AS ok')).success).to.equal(true);
  });

  it('keeps a statement timeout the user set for the session', async () => {
    await run("SET statement_timeout = '7s'");
    await run('SELECT * FROM exec_t');
    expect(rows(await run('SHOW statement_timeout'))[0].statement_timeout).to.equal('7s');
  });

  it('shows errors whose text contains "cancel", and a statement timeout', async () => {
    const missing = await run('SELECT cancelled_at FROM exec_t');
    expect(missing.success).to.equal(false);
    expect(error(missing).errorCode).to.equal('42703');
    await run("SET statement_timeout = '100ms'");
    const timeout = await run('SELECT pg_sleep(5)');
    expect(timeout.cancelled).to.equal(undefined);
    expect(error(timeout).errorCode).to.equal('57014');
  });

  it('tells where an error is in the text that was run', async () => {
    const sql = "SELECT '😀';\n\n  SELECT nope FROM exec_t;";
    const result = await run(sql);
    expect(sql.slice(error(result).errorOffset)).to.match(/^nope/);
    expect(error(result).statement).to.deep.include({ index: 1, total: 2 });
  });

  it('limits a plain SELECT, but never SELECT INTO', async () => {
    expect(rows(await run('SELECT * FROM exec_t -- all', { paging: false }))).to.have.length(1000);
    expect(rows(await run('SELECT * FROM exec_t FETCH FIRST 5 ROWS ONLY', { paging: false }))).to.have.length(5);
    warn.resolves('Execute' as never);
    await run('SELECT * INTO TEMP exec_copy FROM exec_t', { paging: false });
    expect(rows(await run('SELECT count(*)::int AS n FROM exec_copy'))[0].n).to.equal(1500);
  });

  it('read-only mode refuses writes in any statement of a run', async () => {
    connection.readOnlyMode = true;
    const result = await run('SELECT 1; DELETE FROM exec_t');
    expect(result.success).to.equal(false);
    expect(error(result).error).to.contain('read-only');
    connection.readOnlyMode = false;
    expect(rows(await run('SELECT count(*)::int AS n FROM exec_t'))[0].n).to.equal(1500);
  });

  it('read-only mode is also set on the server, for writes hidden in a function', async () => {
    await (await session()).query('CREATE OR REPLACE FUNCTION exec_f() RETURNS int LANGUAGE sql AS $$ DELETE FROM exec_t RETURNING id $$');
    await manager.closeAll();
    connection.readOnlyMode = true;
    const result = await run('SELECT exec_f()');
    expect(error(result).errorCode).to.equal('25006');
    await manager.closeAll();
    connection.readOnlyMode = false;
    await (await session()).query('DROP FUNCTION exec_f()');
  });

  it('uses the SSL mode of the saved connection, and never downgrades it', async () => {
    // The test server has no SSL, so a connection that asks for it must fail.
    for (const settings of [{ sslmode: 'verify-full' }, { sslmode: 'prefer', environment: 'production' }]) {
      await manager.closeAll();
      Object.assign(connection, settings);
      const result = await run('SELECT 1');
      expect(result.success, JSON.stringify(settings)).to.equal(false);
      expect(error(result).error).to.contain('SSL');
      await manager.getPooledClient({ id: connection.id, host: connection.host, port: connection.port, username: connection.username, database: DB_NAME, name: 'x' }).then(
        (client) => (client.release(), expect.fail('connected without SSL')),
        (e: Error) => expect(e.message).to.contain('SSL'),
      );
    }
    Object.assign(connection, { sslmode: 'disable', environment: undefined });
  });

  it('running all statements on production always asks, and runs nothing when refused', async () => {
    connection.environment = 'production';
    const refused = await run('SELECT 1', { runAll: true });
    expect(refused.cancelled).to.equal(true);
    expect(warn.firstCall.args[0]).to.contain('PRODUCTION');
    expect(rows(refused)).to.equal(undefined);
    expect((await run('SELECT 1')).success, 'a single read does not ask').to.equal(true);
    expect(warn.callCount).to.equal(1);
  });
});
