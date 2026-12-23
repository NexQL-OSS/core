import { expect } from 'chai';
import * as sinon from 'sinon';
import { Client } from 'pg';
import * as vscode from 'vscode';
import { SqlIntelligenceProvider } from '../../features/sqlIntelligence/register';
import { setSqlFileLookup } from '../../lib/sqlFileRegistry';
import { SqlCompletionProvider } from '../../providers/SqlCompletionProvider';
import { ConnectionManager } from '../../services/ConnectionManager';
import { DdlViewerService } from '../../services/DdlViewerService';
import { SecretStorageService } from '../../services/SecretStorageService';
import { ConnectionUtils } from '../../utils/connectionUtils';

/** Hover and go to definition against a real server. Only VS Code is faked. */
describe('SQL intelligence on a server', function () {
  this.timeout(120_000);
  const { DB_HOST = 'localhost', DB_PORT = '5432', DB_USER = 'testuser', DB_PASSWORD = 'testpass', DB_NAME = 'testdb' } = process.env;
  const server = { host: DB_HOST, port: Number(DB_PORT), user: DB_USER, password: DB_PASSWORD, database: DB_NAME };
  const schema = `intel_${process.pid}`;
  const other = `"Intel_Other_${process.pid}"`;
  const bulk = `intel_bulk_${process.pid}`;
  const connection = {
    id: 'intel', name: 'Local', host: DB_HOST, port: Number(DB_PORT), username: DB_USER, database: DB_NAME, sslmode: 'disable',
    options: `-c search_path=${schema}`,
  };
  let admin: Client;
  let sandbox: sinon.SinonSandbox;
  let provider: SqlIntelligenceProvider;
  const logged: string[] = [];

  before(async () => {
    admin = new Client(server);
    await admin.connect();
    await admin.query(`
      DROP SCHEMA IF EXISTS ${schema}, ${other}, ${bulk} CASCADE;
      CREATE SCHEMA ${schema}; CREATE SCHEMA ${other}; CREATE SCHEMA ${bulk};
      SET search_path = ${schema};
      CREATE TABLE users (id int PRIMARY KEY, "Email" text NOT NULL, note text);
      COMMENT ON TABLE users IS 'People <b>[x](command:y)</b>';
      COMMENT ON COLUMN users.note IS 'free | text';
      CREATE TABLE orders (id int, line int, user_id int REFERENCES users, total numeric(10,2), PRIMARY KEY (id, line));
      CREATE VIEW emails AS SELECT "Email" FROM users;
      CREATE MATERIALIZED VIEW counts AS SELECT count(*) AS n FROM users;
      CREATE TABLE events (at date NOT NULL) PARTITION BY RANGE (at);
      CREATE TABLE events_2026 PARTITION OF events FOR VALUES FROM ('2026-01-01') TO ('2027-01-01');
      CREATE FUNCTION add_one(x int) RETURNS int LANGUAGE sql AS 'SELECT x + 1';
      COMMENT ON FUNCTION add_one(int) IS 'adds one';
      CREATE FUNCTION add_one(x numeric) RETURNS numeric LANGUAGE sql AS 'SELECT x + 1';
      CREATE PROCEDURE noop() LANGUAGE sql AS 'SELECT 1';
      CREATE TABLE ${other}.users (region text);
    `);
    await admin.query(Array.from({ length: 1000 }, (_, i) =>
      `CREATE TABLE ${bulk}.t${i} (id int PRIMARY KEY, a text, b int, c timestamptz);`).join('\n'));
  });

  after(async () => {
    // One schema at a time and in parts: all at once needs more locks than a server has.
    for (let i = 0; i < 1000; i += 100) {
      await admin.query(`DROP TABLE IF EXISTS ${Array.from({ length: 100 }, (_, j) => `${bulk}.t${i + j}`).join(', ')}`);
    }
    await admin.query(`DROP SCHEMA IF EXISTS ${schema}, ${other}, ${bulk} CASCADE`);
    await admin.end();
  });

  beforeEach(() => {
    sandbox = sinon.createSandbox();
    logged.length = 0;
    sandbox.stub(ConnectionUtils, 'getConnections').callsFake(() => [{ ...connection }]);
    sandbox.stub(vscode.workspace, 'getConfiguration').callsFake((() => ({
      get: (key: string, fallback: unknown) => (key === 'postgresExplorer.connections' ? [{ ...connection }] : fallback),
    })) as never);
    sandbox.stub(SecretStorageService, 'getInstance').returns({ getPassword: async () => DB_PASSWORD } as never);
    SqlCompletionProvider.setInstance(new SqlCompletionProvider());
    setSqlFileLookup(() => ({ connectionId: connection.id, database: DB_NAME }));
    provider = new SqlIntelligenceProvider((m) => logged.push(m));
  });

  afterEach(async () => {
    sandbox.restore();
    setSqlFileLookup(undefined);
    await ConnectionManager.getInstance().closeAll();
  });

  /** `|` marks the cursor. */
  function file(marked: string): [any, any] {
    const offset = marked.indexOf('|');
    const text = marked.slice(0, offset) + marked.slice(offset + 1);
    return [{
      uri: { scheme: 'file', path: '/a.sql', fsPath: '/a.sql', toString: () => 'file:///a.sql' },
      getText: () => text,
      offsetAt: (p: any) => p.offset,
      positionAt: (at: number) => ({ offset: at }),
    }, { offset }];
  }

  async function hover(marked: string): Promise<string | undefined> {
    const result: any = await provider.provideHover(...file(marked));
    expect(logged).to.deep.equal([]);
    return result?.contents.value.replace(/\\(.)/g, '$1');
  }

  it('shows a table with types, nullability, keys and comments', async () => {
    const text = await hover('select * from |users');
    expect(text).to.contain(`**${schema}.users** — table`).and.contain('People <b>[x](command:y)</b>');
    expect(text).to.contain('| id | integer | not null | PK |');
    expect(text).to.contain('| Email | text | not null |');
    expect(text).to.contain('| note | text | null |  | free | text |');
    const orders = await hover('select * from |orders');
    expect(orders).to.contain(`| user_id | integer | null | FK → ${schema}.users.id |`);
    expect(orders).to.contain('| line | integer | not null | PK |').and.contain('numeric(10,2)');
  });

  it('shows columns through aliases, and views, partitions and quoted schemas', async () => {
    expect(await hover('select o.|user_id from orders o')).to.contain(`${schema}.orders.user_id** — column of table`);
    expect(await hover('select |"Email" from users')).to.contain('text, not null');
    expect(await hover('select * from |emails')).to.contain('— view');
    expect(await hover('select * from |counts')).to.contain('— materialized view');
    expect(await hover('select * from |events')).to.contain('— partitioned table');
    expect(await hover('select * from |events_2026')).to.contain('— partition');
    expect(await hover(`select * from ${other}.|users`)).to.contain('| region |');
    expect(await hover(`set search_path = ${other};\nselect * from |users`)).to.contain('| region |');
  });

  it('shows every overload of a function, and procedures', async () => {
    const text = await hover('select |add_one(1)');
    expect(text).to.contain('add_one(x integer) → integer').and.contain('add_one(x numeric) → numeric').and.contain('adds one');
    expect(await hover('call |noop()')).to.contain('— procedure');
  });

  it('shows nothing for unknown names and CTEs over tables', async () => {
    expect(await hover('select * from |missing')).to.equal(undefined);
    expect(await hover('with users as (select 1 as x) select users.|note from users')).to.equal(undefined);
  });

  it('opens the DDL of the object read-only', async () => {
    let content: vscode.TextDocumentContentProvider | undefined;
    sandbox.stub(vscode.workspace as any, 'registerTextDocumentContentProvider').callsFake(((_scheme: string, p: any) => {
      content = p;
      return { dispose: () => undefined };
    }) as never);
    const service = new DdlViewerService({} as never, { onDidChangeSelection: () => ({ dispose: () => undefined }) } as never);

    async function ddl(marked: string): Promise<string> {
      const location: any = await provider.provideDefinition(...file(marked));
      const uri = location.uri.toString() as string;
      expect(uri).to.match(/^nexql-ddl:/);
      const query = uri.slice(uri.indexOf('?') + 1);
      return (await content!.provideTextDocumentContent({ query, toString: () => uri } as never, undefined as never))!;
    }

    try {
      expect(await ddl('select * from |users')).to.contain('CREATE TABLE').and.contain('"Email"');
      expect(await ddl('select o.|total from orders o')).to.contain('CREATE TABLE').and.contain('"orders"');
      expect(await ddl('select * from |emails')).to.contain('CREATE OR REPLACE VIEW');
      expect(await ddl('select * from |counts')).to.match(/CREATE MATERIALIZED VIEW/i);
      expect(await ddl('select * from |events_2026')).to.contain('PARTITION OF');
      expect(await ddl('select |add_one(1)')).to.contain('add_one');
    } finally {
      service.dispose();
    }
  });

  it('answers in time with 1000 tables cached', async () => {
    let started = Date.now();
    await hover(`select * from ${bulk}.|t500`);
    const cold = Date.now() - started;
    const warm: number[] = [];
    for (let i = 0; i < 20; i++) {
      started = performance.now();
      expect(await hover(`select * from ${bulk}.|t500`)).to.contain('t500');
      warm.push(performance.now() - started);
    }
    started = performance.now();
    await hover(`select * from ${bulk}.|t501`);
    const uncachedObject = performance.now() - started;
    warm.sort((a, b) => a - b);
    console.log(`      1000 tables: first hover ${cold} ms, another object ${uncachedObject.toFixed(1)} ms, repeated (median) ${warm[10].toFixed(1)} ms`);
    expect(warm[10]).to.be.lessThan(100);
  });
});
