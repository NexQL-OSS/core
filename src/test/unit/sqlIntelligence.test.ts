import { expect } from 'chai';
import * as sinon from 'sinon';
import * as vscode from 'vscode';
import { escapeMarkdown, functionText, relationText } from '../../features/sqlIntelligence/hoverText';
import { catalogLookup, registerSqlIntelligence, SqlIntelligenceProvider } from '../../features/sqlIntelligence/register';
import { resolveSqlName, searchPathSetIn, type Target } from '../../features/sqlIntelligence/resolve';
import { setSqlFileLookup } from '../../lib/sqlFileRegistry';
import { SqlCompletionProvider, type CatalogSnapshot } from '../../providers/SqlCompletionProvider';
import { ConnectionManager } from '../../services/ConnectionManager';
import { isSshBackground } from '../../services/ssh/sshContext';
import { ConnectionUtils } from '../../utils/connectionUtils';

const tables: Record<string, string[]> = {
  'public.users': ['id', 'email', 'name', 'total'],
  'public.orders': ['id', 'user_id', 'total', 'placed'],
  'public.Mixed Case': ['Id', 'id'],
  'sales.users': ['id', 'region'],
  'sales.leads': ['id'],
};
const catalog: CatalogSnapshot = {
  objects: [
    ...Object.keys(tables).map((t) => ({ schema: t.split('.')[0], objectName: t.split('.')[1], objectType: 'table' })),
    { schema: 'public', objectName: 'add_one', objectType: 'function' },
  ],
  columns: Object.entries(tables).flatMap(([t, columns]) => columns.map((columnName) => ({
    schema: t.split('.')[0], tableName: t.split('.')[1], columnName, dataType: 'int',
  }))),
};

function short(target: Target | undefined): string | undefined {
  switch (target?.kind) {
    case undefined: return undefined;
    case 'relation': return `table ${target.schema}.${target.name}`;
    case 'column': return `column ${target.schema}.${target.table}.${target.column}`;
    case 'function': return `function ${target.schema}.${target.name}`;
    case 'cte': return `cte ${target.name}`;
    case 'alias': return `alias ${target.name} of ${typeof target.of === 'string' ? target.of : short(target.of)}`;
  }
}

/** `|` marks the cursor, just before the character it is on. */
function at(marked: string, searchPath = ['public']) {
  const offset = marked.indexOf('|');
  const sql = marked.slice(0, offset) + marked.slice(offset + 1);
  return resolveSqlName(sql, offset, catalogLookup(catalog, searchPath));
}

function check(cases: Array<[string, string | undefined]>, searchPath?: string[]): void {
  for (const [sql, expected] of cases) {
    expect(short(at(sql, searchPath)?.target), sql).to.equal(expected);
  }
}

describe('SQL intelligence: what a name means', () => {
  it('resolves tables, columns and functions, qualified or not', () => {
    check([
      ['select * from |users', 'table public.users'],
      ['select * from use|rs', 'table public.users'],
      ['select * from users|', 'table public.users'],
      ['select * from sales.|users', 'table sales.users'],
      ['select * from sa|les.users', undefined],
      ['select |email from users', 'column public.users.email'],
      ['select users.|email from users', 'column public.users.email'],
      ['select |users.email from users', 'table public.users'],
      ['select sales.users.|region from sales.users', 'column sales.users.region'],
      ['select |add_one(1)', 'function public.add_one'],
      ['select public.|add_one(1)', 'function public.add_one'],
      ['alter table |users add column x int', 'table public.users'],
      ['alter table users drop column |email', 'column public.users.email'],
      ['truncate |users', 'table public.users'],
      ['create index i on |users (email)', 'table public.users'],
      ['create index i on users (|email)', 'column public.users.email'],
      ['select |nothing from users', undefined],
      ['|select 1', undefined],
    ]);
  });

  it('follows aliases, also in sub-queries and writes', () => {
    check([
      ['select u.|total from orders o join users u on u.id = o.user_id', 'column public.users.total'],
      ['select o.|total from orders o join users u on u.id = o.user_id', 'column public.orders.total'],
      ['select |u.id from users as u', 'alias u of table public.users'],
      ['select id from users |u', 'alias u of table public.users'],
      // The alias wins over the table of the same name.
      ['select users.|total from orders users', 'column public.orders.total'],
      ['select |total from users, orders', undefined],
      ['select |email from users, orders', 'column public.users.email'],
      ['select (select max(|placed) from orders) from users', 'column public.orders.placed'],
      ['select 1 from users u where exists (select 1 from orders o where o.user_id = u.|id)', 'column public.users.id'],
      ['select s.|email from (select email from users) s', undefined],
      ['select |s.email from (select email from users) s', 'alias s of subquery'],
      ['update users u set |total = 1 from orders o where o.user_id = u.id', 'column public.users.total'],
      ['insert into orders (user_id, |total) values (1, 2)', 'column public.orders.total'],
      ['insert into users (id) values (1) on conflict (id) do update set name = excluded.|email', 'column public.users.email'],
      ['delete from users using orders o where o.|placed is null', 'column public.orders.placed'],
      ['select |id from leads union select id from orders', undefined],
      ['select id from users union select |placed from orders', 'column public.orders.placed'],
      // Output aliases are not columns.
      ['select count(*) |total from users', undefined],
      ['select email as |name from users', undefined],
      ['select 1 |name from users', undefined],
      ['select id::|name from users', undefined],
      ['select extract(epoch from |placed) from orders', 'column public.orders.placed'],
      ['select id is distinct from |total from orders', 'column public.orders.total'],
      ['select distinct on (user_id) |total from orders', 'column public.orders.total'],
    ]);
  });

  it('never shows a table for a CTE or an alias that shadows it', () => {
    check([
      ['with users as (select 1 as x) select * from |users', 'cte users'],
      ['with |users as (select 1) select * from users', 'cte users'],
      ['with users as (select 1) select |users.x from users', 'cte users'],
      ['with users as (select 1) select users.|email from users', undefined],
      ['with users as (select 1) select |email from users', undefined],
      ['with users as (select 1) select u.|email from users u', undefined],
      ['with users as (select 1) select |u.x from users u', 'alias u of cte users'],
      // A CTE that is not recursive does not see itself.
      ['with users as (select * from |users) select * from users', 'table public.users'],
      ['with recursive users as (select 1 union all select * from |users) select 1', 'cte users'],
      // Schema-qualified is always the table.
      ['with users as (select 1) select * from public.|users', 'table public.users'],
      ['with t as (select 1) select * from t; select * from |users', 'table public.users'],
      ['select * from (with users as (select 1) select * from users) s, |users', 'table public.users'],
      ['select orders.|total from users orders', 'column public.users.total'],
    ]);
  });

  it('folds case as PostgreSQL does and keeps quoted names exact', () => {
    check([
      ['select * from |USERS', 'table public.users'],
      ['select * from |"users"', 'table public.users'],
      ['select * from |"Users"', undefined],
      ['select * from |"Mixed Case"', 'table public.Mixed Case'],
      ['select * from |mixed', undefined],
      ['select |"Id" from "Mixed Case"', 'column public.Mixed Case.Id'],
      ['select |Id from "Mixed Case"', 'column public.Mixed Case.id'],
      ['select "M".|"Id" from "Mixed Case" "M"', 'column public.Mixed Case.Id'],
      ['select m.|"Id" from "Mixed Case" "M"', undefined],
    ]);
  });

  it('follows the search path', () => {
    check([['select * from |users', 'table sales.users'], ['select * from |orders', 'table public.orders']], ['sales', 'public']);
    check([['select * from |leads', undefined]]);
    expect(searchPathSetIn('set search_path to sales, "Public"; select 1', 40, 'me')).to.deep.equal(['sales', 'Public']);
    expect(searchPathSetIn("SET SESSION search_path = '$user', public;\nselect 1", 50, 'me')).to.deep.equal(['me', 'public']);
    expect(searchPathSetIn('set search_path = sales; reset search_path; select 1', 50, 'me')).to.equal(undefined);
    expect(searchPathSetIn('select 1; set search_path = sales;', 8, 'me')).to.equal(undefined);
    expect(searchPathSetIn("select 'set search_path = sales';", 33, 'me')).to.equal(undefined);
  });

  it('finds nothing in comments, strings and function bodies', () => {
    for (const sql of [
      'select 1 -- from |users',
      'select 1 /* from |users */',
      "select 'from |users'",
      "select E'it\\'s |users'",
      'select $$ from |users $$',
      'create function f() returns int language sql as $f$ select id from |users $f$',
    ]) {
      expect(at(sql), sql).to.equal(undefined);
    }
  });

  it('looks only at its own statement', () => {
    check([
      ['select * from orders o; select o.|total from users', undefined],
      ['select |total from orders; select * from users', 'column public.orders.total'],
      ["select ';' from users; select |placed from orders", 'column public.orders.placed'],
    ]);
  });
});

describe('SQL intelligence: hover text', () => {
  const hostile = '<img src=x onerror=alert(1)> [run](command:evil) ![a](http://h/x) | `b`\n# c';

  it('escapes names, types and comments', () => {
    const text = relationText('public', hostile, {
      relkind: 'r', isPartition: false, comment: hostile,
      columns: [{ name: hostile, type: hostile, notNull: false, primaryKey: false, comment: hostile }],
      foreignKeys: [{ columns: [hostile], schema: hostile, table: hostile, references: [hostile] }],
    });
    expect(text).not.to.match(/(^|[^\\])<img|(^|[^\\])\]\(|(^|[^\\])`|\n# c/);
    expect(text.split('\n').filter((l) => l.startsWith('|')).every((l) => l.replace(/\\\|/g, '').split('|').length === 7)).to.equal(true);
    const fn = functionText('public', 'f', [{ prokind: 'f', arguments: hostile, result: hostile, language: 'sql', comment: hostile }])!;
    expect(fn).not.to.match(/(^|[^\\])<img|(^|[^\\])\]\(|(^|[^\\])`/);
    expect(escapeMarkdown('a\\<b')).to.equal('a\\\\\\<b');
  });
});

describe('SQL intelligence: providers', () => {
  let sandbox: sinon.SinonSandbox;
  let pooled: sinon.SinonStub;
  let catalogFor: sinon.SinonStub;
  let background: boolean[];
  let settings: { enabled: boolean };
  let changed: (e: any) => void;
  let hovers: sinon.SinonSpy;
  let definitions: sinon.SinonSpy;
  let disposed: number;

  const document = (scheme: string, path: string, text: string): any => ({
    uri: { scheme, path, fsPath: path, toString: () => `${scheme}:${path}` },
    languageId: 'sql',
    getText: () => text,
    offsetAt: (p: any) => p.offset,
    positionAt: (offset: number) => ({ offset }),
  });
  const position = (offset: number): any => ({ offset });
  const provider = () => new SqlIntelligenceProvider(() => undefined);

  beforeEach(() => {
    sandbox = sinon.createSandbox();
    background = [];
    catalogFor = sandbox.stub().callsFake(async () => {
      background.push(isSshBackground());
      return catalog;
    });
    sandbox.stub(SqlCompletionProvider, 'getInstance').returns({ catalogFor } as never);
    pooled = sandbox.stub().callsFake(async () => {
      background.push(isSshBackground());
      return {
        query: async (sql: string) => ({
          rows: sql.includes('current_schemas') ? [{ path: ['public'] }]
            : [{ relkind: 'r', isPartition: false, comment: 'people', columns: [{ name: 'email', type: 'text', notNull: true, primaryKey: false, comment: null }], foreignKeys: [] }],
        }),
        release: () => undefined,
      };
    });
    sandbox.stub(ConnectionManager, 'getInstance').returns({ getPooledClient: pooled } as never);
    sandbox.stub(ConnectionUtils, 'findConnection').returns({ id: 'c1', username: 'me' });
    setSqlFileLookup((uri) => (uri.fsPath === '/bound.sql' ? { connectionId: 'c1', database: 'db' } : undefined));

    settings = { enabled: false };
    disposed = 0;
    sandbox.stub(vscode.workspace, 'getConfiguration').callsFake((() => ({ get: (_key: string, fallback: unknown) => settings.enabled ?? fallback })) as never);
    sandbox.stub(vscode.workspace, 'onDidChangeConfiguration').callsFake(((listener: (e: any) => void) => {
      changed = listener;
      return { dispose: () => undefined };
    }) as never);
    const registration = () => ({ dispose: () => { disposed++; } });
    hovers = sandbox.stub(vscode.languages, 'registerHoverProvider').callsFake(registration as never) as never;
    definitions = sandbox.stub(vscode.languages, 'registerDefinitionProvider').callsFake(registration as never) as never;
  });

  afterEach(() => {
    sandbox.restore();
    setSqlFileLookup(undefined);
    (vscode.workspace as any).notebookDocuments = [];
  });

  it('registers nothing and queries nothing while the setting is off, and follows it', () => {
    const context: any = { subscriptions: [] };
    registerSqlIntelligence(context, { appendLine: () => undefined } as never);
    expect(hovers.callCount + definitions.callCount).to.equal(0);

    const toggle = (enabled: boolean) => {
      settings.enabled = enabled;
      changed({ affectsConfiguration: (s: string) => s === 'postgresExplorer.sqlIntelligence' });
    };
    toggle(true);
    toggle(true);
    expect(hovers.callCount).to.equal(1);
    expect(definitions.callCount).to.equal(1);
    toggle(false);
    expect(disposed).to.equal(2);
    toggle(true);
    expect(hovers.callCount).to.equal(2);
    expect(catalogFor.callCount + pooled.callCount).to.equal(0);
  });

  it('does nothing in a file that is not connected', async () => {
    const other = document('file', '/other.sql', 'select * from users');
    expect(await provider().provideHover(other, position(15))).to.equal(undefined);
    expect(await provider().provideDefinition(other, position(15))).to.equal(undefined);
    expect(catalogFor.callCount + pooled.callCount).to.equal(0);
  });

  it('does not connect for a comment or a string', async () => {
    const file = document('file', '/bound.sql', "select 'users' -- users");
    expect(await provider().provideHover(file, position(9))).to.equal(undefined);
    expect(await provider().provideHover(file, position(20))).to.equal(undefined);
    expect(catalogFor.callCount + pooled.callCount).to.equal(0);
  });

  it('hovers in a connected file, in the background, with untrusted Markdown, and caches', async () => {
    const file = document('file', '/bound.sql', 'select * from users');
    const one = provider();
    const hover: any = await one.provideHover(file, position(15));
    expect(hover.contents.value).to.contain('public\\.users').and.contain('people');
    expect(hover.contents.isTrusted).to.equal(false);
    expect(hover.contents.supportHtml).to.equal(false);
    expect(background).to.not.be.empty.and.to.not.include(false);
    const queries = pooled.callCount;
    await one.provideHover(file, position(15));
    expect(pooled.callCount).to.equal(queries);
    const definition: any = await one.provideDefinition(file, position(15));
    expect(definition.uri.toString()).to.match(/^nexql-ddl:/);
  });

  it('works in a notebook cell of a NexQL notebook, with the search path of an earlier cell', async () => {
    const first = document('vscode-notebook-cell', '/n#1', 'set search_path = sales');
    const cell = document('vscode-notebook-cell', '/n#2', 'select * from users');
    const cells = [first, cell].map((d) => ({ kind: vscode.NotebookCellKind.Code, document: d }));
    (vscode.workspace as any).notebookDocuments = [{ notebookType: 'postgres-notebook', metadata: { connectionId: 'c1', databaseName: 'db' }, getCells: () => cells }];
    const hover: any = await provider().provideHover(cell, position(15));
    expect(hover.contents.value).to.contain('sales\\.users');

    (vscode.workspace as any).notebookDocuments[0].notebookType = 'jupyter-notebook';
    catalogFor.resetHistory();
    expect(await provider().provideHover(cell, position(15))).to.equal(undefined);
    expect(catalogFor.callCount).to.equal(0);
  });

  it('resolves a column that only one of the joined tables has', async () => {
    const sql = 'select email from users, orders';
    const hover: any = await provider().provideHover(document('file', '/bound.sql', sql), position(8));
    expect(hover.contents.value).to.contain('public\\.users\\.email');
  });

  it('goes to the definition of a CTE in the same document', async () => {
    const file = document('file', '/bound.sql', 'with t as (select 1) select * from t');
    const location: any = await provider().provideDefinition(file, position(35));
    expect(location.uri).to.equal(file.uri);
    expect((location.range as any).startLine.offset).to.equal(5);
  });

  it('answers within budget with 1000 tables cached', async () => {
    const big: CatalogSnapshot = {
      objects: Array.from({ length: 1000 }, (_, i) => ({ schema: 'public', objectName: `t${i}`, objectType: 'table' })),
      columns: Array.from({ length: 20_000 }, (_, i) => ({ schema: 'public', tableName: `t${i % 1000}`, columnName: `c${Math.floor(i / 1000)}`, dataType: 'int' })),
    };
    const sql = Array.from({ length: 200 }, (_, i) => `select a.c1, b.c2 from t${i} a join t${i + 1} b on a.c0 = b.c0 where a.c3 > 1;`).join('\n');
    const offset = sql.lastIndexOf('c2 from') ;
    let start = process.hrtime.bigint();
    catalogLookup(big, ['public']);
    const indexing = Number(process.hrtime.bigint() - start) / 1e6;
    start = process.hrtime.bigint();
    for (let i = 0; i < 50; i++) {
      expect(resolveSqlName(sql, offset, catalogLookup(big, ['public']))?.target.kind).to.equal('column');
    }
    const each = Number(process.hrtime.bigint() - start) / 50 / 1e6;
    console.log(`      index 1000 tables: ${indexing.toFixed(1)} ms; resolve in a ${sql.length} character text: ${each.toFixed(2)} ms`);
    expect(each).to.be.lessThan(100);
  });
});
