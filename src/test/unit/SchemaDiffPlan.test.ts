import { expect } from 'chai';
import {
  alembicHeads,
  migrationFormats,
  MigrationFormat,
  migrationSteps,
  relocateFiles,
  renderMigrationFiles,
  supportsConcurrentIndexes,
} from '../../features/schemaDiff/migrationFiles';
import {
  MigrationPlan,
  PlanInput,
  planMigration,
  planUpAndDown,
  topologicalOrder,
} from '../../features/schemaDiff/migrationPlan';
import { diffObjects, keyOf, objectKey } from '../../features/schemaDiff/objectDiff';
import { labelStatement } from '../../features/schemaDiff/statementLabels';
import type {
  ColumnSnapshot,
  SchemaObject,
  SchemaSnapshot,
  TableSnapshot,
} from '../../features/schemaDiff/schemaDiffTypes';
import { MIGRATION_FRAMEWORKS } from '../../features/migrations/migrationFrameworks';

const column = (name: string, type = 'integer', extra: Partial<ColumnSnapshot> = {}): ColumnSnapshot => ({
  column_name: name, data_type: type, not_null: false, default_value: null, ordinal: 1, ...extra,
});

const table = (name: string, columns: ColumnSnapshot[], extra: Partial<TableSnapshot> = {}): TableSnapshot => ({
  name, schema: 's', columns, constraints: [], indexes: [], ...extra,
});

const schema = (parts: Partial<SchemaSnapshot> = {}): SchemaSnapshot => ({
  tables: [], objects: [], dependencies: [], serverVersion: 170000, ...parts,
});

const view = (name: string, definition: string, columns: [string, string][] = [['id', 'integer']]): SchemaObject => ({
  kind: 'view', name, definition, options: [], columns: columns.map(([n, type]) => ({ name: n, type })),
});
const matview = (name: string, definition: string): SchemaObject => ({
  kind: 'matview', name, definition, options: [], indexes: [],
});
const fn = (name: string, argTypes: string, body = 'SELECT 1', result = 'integer'): SchemaObject => ({
  kind: 'function', name, argTypes, result, procedure: false, argNames: '{x}', argDefaults: 0,
  definition: `CREATE OR REPLACE FUNCTION ${name}(x ${argTypes})\n RETURNS ${result}\n LANGUAGE sql\nAS $function$${body}$function$`,
});
const enumType = (name: string, ...values: string[]): SchemaObject => ({ kind: 'enum', name, values });
const sequence = (name: string, step = 1, ownedBy: { table: string; column: string } | null = null): SchemaObject => ({
  kind: 'sequence', name, data_type: 'bigint', options: [`INCREMENT BY ${step}`], ownedBy,
});
const trigger = (name: string, on: string, definition = `CREATE TRIGGER ${name} BEFORE UPDATE ON ${on} FOR EACH ROW EXECUTE FUNCTION touch()`): SchemaObject => ({
  kind: 'trigger', name, table: on, definition, enabled: 'O',
});
const policy = (name: string, on: string, using = '(id > 0)'): SchemaObject => ({
  kind: 'policy', name, table: on, command: 'SELECT', permissive: true, roles: [], using, check: null,
});
const extension = (name: string): SchemaObject => ({ kind: 'extension', name, version: '1.0', schema: 'public' });

const plan = (current: SchemaSnapshot, desired: SchemaSnapshot, extra: Partial<PlanInput> = {}): MigrationPlan =>
  planMigration({ sourceSchema: 's', targetSchema: 't', current, desired, ...extra }).plan;

const all = (p: MigrationPlan) => [...p.before, ...p.main, ...p.after];
const enabled = (p: MigrationPlan) => all(p).filter((s) => s.enabled).map((s) => s.sql);
const at = (p: MigrationPlan, pattern: RegExp): number => {
  const index = all(p).findIndex((s) => pattern.test(s.sql));
  expect(index, `${pattern} in\n${all(p).map((s) => s.sql).join('\n')}`).to.be.at.least(0);
  return index;
};
const inOrder = (p: MigrationPlan, ...patterns: RegExp[]) => {
  const found = patterns.map((x) => at(p, x));
  expect(found).to.deep.equal([...found].sort((a, b) => a - b));
};
const selectAll = (current: SchemaSnapshot, desired: SchemaSnapshot) =>
  plan(current, desired, { selected: new Set(plan(current, desired).destructive.map((d) => d.id)) });
const dep = (from: string, to: string, col?: string) => ({ from, to, ...(col ? { column: col } : {}) });

const key = {
  table: (n: string) => objectKey('table', n),
  view: (n: string) => objectKey('view', n),
  fn: (n: string) => objectKey('function', n),
  enum: (n: string) => objectKey('enum', n),
  trigger: (t: string, n: string) => objectKey('trigger', n, t),
  policy: (t: string, n: string) => objectKey('policy', n, t),
};

describe('Schema Diff 2: objects', () => {
  const cases: Array<[string, SchemaObject, SchemaObject, RegExp, RegExp, RegExp]> = [
    ['view', view('v', 'SELECT 1 AS id'), view('v', 'SELECT 2 AS id'),
      /^CREATE VIEW "s"\."v"/, /^DROP VIEW "s"\."v";/, /^CREATE OR REPLACE VIEW "s"\."v"/],
    ['materialized view', matview('m', 'SELECT 1'), matview('m', 'SELECT 2'),
      /^CREATE MATERIALIZED VIEW "s"\."m"/, /^DROP MATERIALIZED VIEW "s"\."m";/, /^CREATE MATERIALIZED VIEW/m],
    ['function', fn('f', 'integer'), fn('f', 'integer', 'SELECT 2'),
      /^CREATE OR REPLACE FUNCTION "s"\.f\(x integer\)/, /^DROP FUNCTION "s"\."f"\(integer\);/, /SELECT 2/],
    ['enum', enumType('e', 'a'), enumType('e', 'a', 'b'),
      /^CREATE TYPE "s"\."e" AS ENUM \('a'\);/, /^DROP TYPE "s"\."e";/, /ADD VALUE IF NOT EXISTS 'b' AFTER 'a'/],
    ['sequence', sequence('q'), sequence('q', 5),
      /^CREATE SEQUENCE "s"\."q" AS bigint INCREMENT BY 1;/, /^DROP SEQUENCE "s"\."q";/, /^ALTER SEQUENCE "s"\."q" AS bigint INCREMENT BY 5;/],
    ['trigger', trigger('g', 'a'), trigger('g', 'a', 'CREATE TRIGGER g AFTER DELETE ON a EXECUTE FUNCTION touch()'),
      /^CREATE TRIGGER g BEFORE/, /^DROP TRIGGER "g" ON "s"\."a";/, /^CREATE TRIGGER g AFTER/m],
    ['policy', policy('p', 'a'), policy('p', 'a', '(id > 1)'),
      /^CREATE POLICY "p" ON "s"\."a"\n {2}AS PERMISSIVE FOR SELECT TO PUBLIC\n {2}USING \(\(id > 0\)\);/,
      /^DROP POLICY "p" ON "s"\."a";/, /USING \(\(id > 1\)\)/],
    ['extension', extension('citext'), extension('citext'),
      /^CREATE EXTENSION IF NOT EXISTS "citext" WITH SCHEMA "public";/, /^DROP EXTENSION "citext";/, /^$/],
  ];
  const a = table('a', [column('id')]);
  const base = (objects: SchemaObject[]) => schema({ tables: [a], objects });

  for (const [name, object, changed, create, drop, change] of cases) {
    it(`adds, drops and changes a ${name}`, () => {
      const added = plan(base([]), base([object]));
      expect(enabled(added).join('\n')).to.match(create);
      expect(added.destructive).to.deep.equal([]);

      const removed = plan(base([object]), base([]));
      expect(removed.destructive).to.have.length(1);
      const off = all(removed).find((s) => drop.test(s.sql))!;
      expect([off.enabled, off.label]).to.deep.equal([false, 'destructive']);
      const on = selectAll(base([object]), base([]));
      expect(enabled(on).join('\n')).to.match(drop);

      expect(enabled(plan(base([object]), base([object])))).to.deep.equal([]);
      if (name !== 'extension') {
        expect(enabled(plan(base([object]), base([changed]))).join('\n')).to.match(change);
        expect(diffObjects(base([object]), base([changed]))[0].status).to.equal('changed');
      }
    });
  }

  it('keys overloads by argument types', () => {
    const current = base([fn('f', 'integer'), fn('f', 'text')]);
    const desired = base([fn('f', 'integer', 'SELECT 9')]);
    const p = selectAll(current, desired);
    expect(enabled(p).join('\n')).to.include('DROP FUNCTION "s"."f"(text);').and.include('SELECT 9')
      .and.not.include('"f"(integer);');
    expect(keyOf(fn('f', 'integer'))).to.not.equal(keyOf(fn('f', 'text')));
  });

  it('quotes names', () => {
    const p = plan(schema(), schema({
      objects: [enumType('We"ird', "it's"), view('My "View"', 'SELECT 1 AS id')],
    }));
    const text = enabled(p).join('\n');
    expect(text).to.include(`CREATE TYPE "s"."We""ird" AS ENUM ('it''s');`).and.include('CREATE VIEW "s"."My ""View"""');
  });
});

describe('Schema Diff 2: views', () => {
  const before = view('v', 'SELECT id, name', [['id', 'integer'], ['name', 'text']]);
  const run = (after: SchemaObject) =>
    enabled(plan(schema({ objects: [before] }), schema({ objects: [after] }))).join('\n');

  it('replaces a view that only gains columns', () => {
    const text = run(view('v', 'SELECT id, name, x', [['id', 'integer'], ['name', 'text'], ['x', 'integer']]));
    expect(text).to.include('CREATE OR REPLACE VIEW').and.not.include('DROP VIEW');
  });

  for (const [what, columns] of [
    ['loses a column', [['id', 'integer']]],
    ['renames a column', [['id', 'integer'], ['title', 'text']]],
    ['retypes a column', [['id', 'bigint'], ['name', 'text']]],
  ] as [string, [string, string][]][]) {
    it(`drops and creates a view that ${what}`, () => {
      const text = run(view('v', 'SELECT other', columns));
      expect(text).to.include('DROP VIEW "s"."v";').and.include('CREATE VIEW "s"."v"').and.not.include('OR REPLACE');
    });
  }

  it('drops and creates a function whose result type changes', () => {
    const p = plan(schema({ objects: [fn('f', 'integer')] }), schema({ objects: [fn('f', 'integer', 'SELECT 1', 'text')] }));
    inOrder(p, /^DROP FUNCTION "s"\."f"\(integer\)/, /^CREATE OR REPLACE FUNCTION/);
    expect(p.destructive).to.deep.equal([]);
  });
});

describe('Schema Diff 2: order', () => {
  it('creates in dependency order and drops in reverse', () => {
    // Names are chosen so that neither alphabet nor kind gives the right order.
    const objects = [view('a_top', 'SELECT FROM z_base'), view('z_base', 'SELECT FROM t'), fn('touch', ''),
      enumType('mood', 'x'), trigger('g', 't')];
    const desired = schema({
      tables: [table('t', [column('id'), column('m', 'mood')])],
      objects,
      dependencies: [
        dep(key.view('a_top'), key.view('z_base')), dep(key.view('z_base'), key.table('t'), 'id'),
        dep(key.table('t'), key.enum('mood')), dep(key.trigger('t', 'g'), key.fn('touch()')),
        dep(key.trigger('t', 'g'), key.table('t')),
      ],
    });
    inOrder(plan(schema(), desired), /CREATE TYPE/, /CREATE TABLE/, /VIEW "s"\."z_base"/, /VIEW "s"\."a_top"/, /CREATE TRIGGER/);
    const dropped = selectAll(desired, schema());
    inOrder(dropped, /DROP VIEW "s"\."a_top"/, /DROP VIEW "s"\."z_base"/, /DROP TABLE/, /DROP FUNCTION/, /DROP TYPE/);
    // The trigger goes with its table.
    expect(enabled(dropped).join()).to.not.include('DROP TRIGGER');
  });

  it('creates a function before the table whose default calls it', () => {
    const desired = schema({
      tables: [table('t', [column('id', 'integer', { default_value: 'next_id()' })])],
      objects: [fn('next_id', '')],
      dependencies: [dep(key.table('t'), key.fn('next_id()'))],
    });
    inOrder(plan(schema(), desired), /FUNCTION/, /CREATE TABLE/);
  });

  it('puts keys before the view that groups by them', () => {
    const t = table('t', [column('id')], {
      constraints: [{ name: 't_pkey', type: 'PRIMARY KEY', definition: 'PRIMARY KEY (id)' }],
    });
    const desired = schema({ tables: [t], objects: [view('v', 'SELECT id')], dependencies: [dep(key.view('v'), key.table('t'), '#t_pkey')] });
    inOrder(plan(schema(), desired), /CREATE TABLE/, /PRIMARY KEY/, /CREATE VIEW/);
  });

  it('recreates the views around a column that changes type', () => {
    const tables = (type: string) => [table('t', [column('id'), column('age', type)])];
    const objects = [view('v', 'SELECT age', [['age', 'integer']]), view('w', 'SELECT FROM v', [['age', 'integer']]),
      view('other', 'SELECT id'), policy('p', 't', '(age > 1)')];
    const dependencies = [
      dep(key.view('v'), key.table('t'), 'age'), dep(key.view('w'), key.view('v'), 'age'),
      dep(key.view('other'), key.table('t'), 'id'), dep(key.policy('t', 'p'), key.table('t'), 'age'),
    ];
    const p = plan(schema({ tables: tables('integer'), objects, dependencies }),
      schema({ tables: tables('bigint'), objects, dependencies }));
    inOrder(p, /DROP VIEW "s"\."w"/, /DROP VIEW "s"\."v"/, /TYPE bigint/, /CREATE VIEW "s"\."v"/, /CREATE VIEW "s"\."w"/);
    inOrder(p, /DROP POLICY/, /TYPE bigint/, /CREATE POLICY/);
    expect(enabled(p).join('\n')).to.not.include('"other"');
  });

  it('drops a view first when the key it groups by is rebuilt', () => {
    const t = (definition: string) => [table('t', [column('id')], { constraints: [{ name: 'k', type: 'PRIMARY KEY', definition }] })];
    const objects = [view('v', 'SELECT id')];
    const dependencies = [dep(key.view('v'), key.table('t'), '#k')];
    const p = plan(schema({ tables: t('PRIMARY KEY (id)'), objects, dependencies }),
      schema({ tables: t('PRIMARY KEY (id) INCLUDE (x)'), objects, dependencies }));
    inOrder(p, /DROP VIEW/, /DROP CONSTRAINT "k"/, /ADD CONSTRAINT "k"/, /CREATE VIEW/);
  });

  it('says when an unselected removal is needed by another change', () => {
    const current = schema({
      tables: [table('t', [column('age')])], objects: [view('gone', 'SELECT age')],
      dependencies: [dep(key.view('gone'), key.table('t'), 'age')],
    });
    const p = plan(current, schema({ tables: [table('t', [column('age', 'bigint')])] }));
    expect(p.notes.join('\n')).to.include('needs view gone to be dropped');
  });

  it('drops a table first when a view takes its name', () => {
    const current = schema({ tables: [table('v', [column('id')])] });
    const desired = schema({ objects: [view('v', 'SELECT 1')] });
    inOrder(selectAll(current, desired), /DROP TABLE "s"\."v"/, /CREATE VIEW "s"\."v"/);
    expect(plan(current, desired).notes.join()).to.include('Select its drop');
  });

  it('leaves out what needs a missing partitioned table, also on the way down', () => {
    const desired = schema({
      partitionedTables: [{ name: 'events', partitionKey: 'RANGE (at)', partitions: [] }],
      objects: [view('v', 'SELECT FROM events')],
      dependencies: [dep(key.view('v'), objectKey('partitioned', 'events'))],
    });
    const { up, down } = planUpAndDown({ sourceSchema: 's', targetSchema: 't', current: schema(), desired });
    expect(all(up)).to.deep.equal([]);
    expect(all(down)).to.deep.equal([]);
    expect(up.unsupported.join()).to.include('view v: needs the partitioned table events');
  });

  it('breaks a cycle instead of looping', () => {
    const [a, b] = [key.table('a'), key.fn('b()')];
    expect(topologicalOrder([a, b], [{ from: a, to: b }, { from: b, to: a }])).to.have.members([a, b]);
  });
});

describe('Schema Diff 2: steps and labels', () => {
  it('adds enum values outside the main transaction, in order', () => {
    const desired = schema({
      tables: [table('t', [column('m', 'mood', { default_value: "'new'::mood" })])],
      objects: [enumType('mood', 'first', 'a', 'new')],
    });
    const p = plan(schema({ tables: [table('t', [column('m', 'mood')])], objects: [enumType('mood', 'a')] }), desired);
    expect(p.before.map((s) => s.sql)).to.deep.equal([
      `ALTER TYPE "s"."mood" ADD VALUE IF NOT EXISTS 'first' BEFORE 'a';`,
      `ALTER TYPE "s"."mood" ADD VALUE IF NOT EXISTS 'new' AFTER 'a';`,
    ]);
    expect(p.main.map((s) => s.sql).join()).to.not.include('ADD VALUE');
    const steps = migrationSteps(p);
    expect(steps.map((s) => s.transaction)).to.deep.equal([false, false, true]);
  });

  for (const [what, values] of [['removes', ['a']], ['reorders', ['b', 'a']], ['renames', ['a', 'c']]] as const) {
    it(`lists an enum that ${what} values and leaves it alone`, () => {
      const p = plan(schema({ objects: [enumType('mood', 'a', 'b')] }), schema({ objects: [enumType('mood', ...values)] }));
      expect(all(p)).to.deep.equal([]);
      expect(p.unsupported.join()).to.include('enum mood: removing, renaming or reordering values is not supported');
    });
  }

  it('casts a column that moves to or from an enum, and sets its default again', () => {
    const t = (type: string) => [table('t', [column('k', type, { default_value: "'a'" })])];
    const text = schema({ tables: t('text') });
    const mood = schema({ tables: t('mood'), objects: [enumType('mood', 'a')] });
    for (const [from, to, type] of [[text, mood, 'mood'], [mood, text, 'text']] as const) {
      inOrder(plan(from, to), /DROP DEFAULT/, new RegExp(`TYPE ${type} USING "k"::text::${type};`), /SET DEFAULT 'a'/);
    }
  });

  it('builds indexes of existing tables with CONCURRENTLY after the transaction', () => {
    const index = (name: string, extra = {}) => ({ name, definition: 'USING btree (id)', is_unique: false, is_primary: false, ...extra });
    const t = (indexes: TableSnapshot['indexes']) => table('t', [column('id')], { indexes });
    const current = schema({ tables: [t([])] });
    const desired = schema({
      tables: [t([index('plain'), index('uniq', { is_unique: true }), index('typed', { needsPath: true })]),
        table('n', [column('id')], { indexes: [index('new_table')] })],
    });
    const p = plan(current, desired, { concurrentIndexes: true });
    expect(p.after.map((s) => [s.sql, s.label])).to.deep.equal([
      ['CREATE INDEX CONCURRENTLY "plain" ON "s"."t" USING btree (id);', 'safe'],
    ]);
    expect(p.main.map((s) => s.sql).join('\n')).to.include('"uniq"').and.include('"typed"').and.include('"new_table"')
      .and.not.include('CONCURRENTLY');
    expect(plan(current, desired).after).to.deep.equal([]);
    expect(supportsConcurrentIndexes('drizzle')).to.equal(false);
  });

  it('labels statements with the lock-risk rules', () => {
    const label = (sql: string, context = {}) => labelStatement(sql, context).label;
    expect(label('CREATE INDEX i ON t (a);')).to.equal('locking');
    expect(labelStatement('CREATE INDEX i ON t (a);').reason).to.include('CONCURRENTLY');
    expect(label('CREATE INDEX CONCURRENTLY i ON t (a);')).to.equal('safe');
    expect(label('CREATE INDEX i ON t (a);', { newTable: true })).to.equal('safe');
    expect(label('ALTER TABLE t ADD COLUMN a int;')).to.equal('locking');
    expect(label('DROP TABLE t;')).to.equal('destructive');
    expect(label('DROP VIEW v;')).to.equal('locking');
    expect(label('DROP VIEW v;', { removes: true })).to.equal('destructive');
    expect(label('CREATE VIEW v AS SELECT 1;')).to.equal('safe');
    expect(label('CREATE OR REPLACE VIEW v AS SELECT 1;')).to.equal('locking');
    expect(label('CREATE TRIGGER g BEFORE UPDATE ON t EXECUTE FUNCTION f();')).to.equal('locking');
  });

  it('treats turning row level security off as destructive', () => {
    const t = (rowSecurity: boolean) => schema({ tables: [table('t', [column('id')], { rowSecurity })] });
    expect(enabled(plan(t(false), t(true))).join()).to.include('ENABLE ROW LEVEL SECURITY');
    const off = plan(t(true), t(false));
    expect(off.main.map((s) => [s.enabled, s.label])).to.deep.include([false, 'destructive']);
    expect(off.destructive[0].title).to.equal('Disable row level security of t');
  });

  it('asks about a rename and never renames', () => {
    const current = schema({
      tables: [table('old_name', [column('id')]), table('t', [column('was', 'text')])], objects: [view('v1', 'SELECT 1')],
    });
    const desired = schema({
      tables: [table('new_name', [column('id')]), table('t', [column('now', 'text')])], objects: [view('v2', 'SELECT 1')],
    });
    const p = plan(current, desired);
    const notes = p.notes.join('\n');
    expect(notes).to.include('table old_name is missing and new_name is new')
      .and.include('column of t was is missing and now is new').and.include('view v1 is missing and v2 is new');
    expect(all(p).map((s) => s.sql).join()).to.not.include('RENAME');
  });

  it('marks what the down script cannot bring back', () => {
    const current = schema({ tables: [table('t', [column('id'), column('old', 'text')])] });
    const desired = schema({ tables: [table('t', [column('id'), column('added', 'text')])] });
    const first = planUpAndDown({ sourceSchema: 's', targetSchema: 't', current, desired });
    const { up, down } = planUpAndDown({
      sourceSchema: 's', targetSchema: 't', current, desired,
      selected: new Set(first.up.destructive.map((d) => d.id)), selectDownDestructive: true,
    });
    expect(enabled(up).join('\n')).to.include('DROP COLUMN "old"').and.include('ADD COLUMN "added"');
    const marked = down.main.filter((s) => s.dataLoss).map((s) => [s.sql.split('\n')[1].trim(), s.dataLoss]);
    expect(marked).to.have.length(2);
    expect(marked[0]).to.deep.equal(['ADD COLUMN "old" text;', 'The structure comes back. The data that the up script dropped does not.']);
    expect(marked[1]).to.deep.equal(['DROP COLUMN "added";', 'Data written since the up script ran is lost.']);
  });

  it('does not undo in the down script what the up script left alone', () => {
    const current = schema({
      tables: [table('t', [column('id'), column('old')]), table('legacy', [column('id')])], objects: [view('v', 'SELECT 1')],
    });
    const { down } = planUpAndDown({
      sourceSchema: 's', targetSchema: 't', current, desired: schema({ tables: [table('t', [column('id')])] }),
    });
    expect(all(down)).to.deep.equal([]);
  });
});

describe('Schema Diff 2: files', () => {
  const current = schema({
    tables: [table('t', [column('id')])], objects: [enumType('mood', 'a'), view('gone', 'SELECT 1')],
    unsupported: ['domain positive'],
  });
  const desired = schema({
    tables: [table('t', [column('id'), column('q', 'text', { default_value: "'?'::text" })], {
      indexes: [{ name: 'i', definition: 'USING btree (id)', is_unique: false, is_primary: false }],
    })],
    objects: [enumType('mood', 'a', 'b'), fn('f', 'integer', "SELECT '?'")],
  });
  const files = (format: MigrationFormat, extra = {}) => renderMigrationFiles({
    ...planUpAndDown({ sourceSchema: 's', targetSchema: 't', current, desired, concurrentIndexes: supportsConcurrentIndexes(format) }),
    format, name: 'Add Mood!', date: new Date('2026-12-23T10:15:00Z'), sourceSchema: 's', targetSchema: 't', ...extra,
  });
  const paths = (format: MigrationFormat) => files(format).map((f) => f.path).sort();
  const content = (format: MigrationFormat, pattern: RegExp) => files(format).find((f) => pattern.test(f.path))!.content;

  it('writes plain up and down files with a header', () => {
    expect(paths('plain')).to.deep.equal(['20261223101500_add_mood.down.sql', '20261223101500_add_mood.up.sql']);
    const up = content('plain', /up\.sql$/);
    expect(up).to.include('-- Not compared or not supported (change these by hand):\n--   - domain positive');
    expect(up).to.include('-- [destructive] Removes something').and.include('-- DROP VIEW "s"."gone";');
    expect(up.split('\n')).to.not.include('DROP VIEW "s"."gone";');
    // The enum value and the concurrent index stay outside BEGIN ... COMMIT.
    expect(up.indexOf("ADD VALUE IF NOT EXISTS 'b'")).to.be.below(up.indexOf('BEGIN;'));
    expect(up.indexOf('CREATE INDEX CONCURRENTLY')).to.be.above(up.indexOf('COMMIT;'));
    expect(up).to.include('SET LOCAL search_path TO "s";').and.include('SET LOCAL check_function_bodies = false;');
    expect(content('plain', /down\.sql$/)).to.include('DROP FUNCTION').and.include('enum mood: removing');
  });

  it('writes Flyway V and U files, with steps outside a transaction configured so', () => {
    expect(paths('flyway')).to.deep.equal([
      'db/migration/U20261223101500__add_mood_1.sql', 'db/migration/U20261223101501__add_mood_2.sql',
      'db/migration/U20261223101502__add_mood_3.sql',
      'db/migration/V20261223101500__add_mood_1.sql', 'db/migration/V20261223101500__add_mood_1.sql.conf',
      'db/migration/V20261223101501__add_mood_2.sql',
      'db/migration/V20261223101502__add_mood_3.sql', 'db/migration/V20261223101502__add_mood_3.sql.conf',
    ]);
    expect(files('flyway')[0].path).to.equal('db/migration/V20261223101501__add_mood_2.sql');
    expect(content('flyway', /V.*_2\.sql$/)).to.include('CREATE OR REPLACE FUNCTION');
    expect(content('flyway', /V.*_2\.sql$/)).to.not.include('BEGIN;');
    expect(content('flyway', /V.*_1\.sql\.conf$/)).to.equal('executeInTransaction=false\n');
    expect(content('flyway', /U.*_3\.sql$/)).to.include('DROP FUNCTION');
    expect(content('flyway', /U.*_2\.sql$/)).to.not.include('DROP FUNCTION');
  });

  it('writes one migration per step for Prisma, golang-migrate and Atlas', () => {
    expect(paths('prisma')).to.deep.equal([
      'prisma/migrations/20261223101500_add_mood_1/migration.sql',
      'prisma/migrations/20261223101501_add_mood_2/migration.sql',
      'prisma/migrations/20261223101502_add_mood_3/down.sql',
      'prisma/migrations/20261223101502_add_mood_3/migration.sql',
    ]);
    expect(content('prisma', /_2\/migration\.sql$/)).to.include('BEGIN;').and.include('COMMIT;');
    expect(paths('golang-migrate')).to.include('migrations/20261223101501_add_mood_2.up.sql')
      .and.include('migrations/20261223101501_add_mood_2.down.sql');
    expect(files('golang-migrate', { directory: 'db/migration' })[0].path).to.match(/^db\/migration\//);
    expect(content('atlas', /migrations\/.*_1\.sql$/)).to.match(/^-- atlas:txmode none\n/);
    expect(paths('atlas')).to.include('migrations_down/20261223101502_add_mood_3.sql');
  });

  it('keeps CONCURRENTLY out of drizzle, which uses one transaction', () => {
    const up = files('drizzle').filter((f) => !f.path.includes('down')).map((f) => f.content).join('\n');
    expect(up).to.not.include('INDEX CONCURRENTLY "');
    expect(up).to.include('--> statement-breakpoint').and.include('by hand first');
  });

  it('writes an Alembic revision chained to the head', () => {
    const [file] = files('alembic', {
      alembicRevisions: ["revision = 'aaa'\ndown_revision = None\n", "revision: str = 'bbb'\ndown_revision: str = 'aaa'\n"],
    });
    expect(file.path).to.equal('alembic/versions/20261223101500_add_mood.py');
    expect(file.content).to.include('down_revision = "bbb"').and.include('with op.get_context().autocommit_block():')
      .and.include('def upgrade():').and.include('def downgrade():').and.include('# [destructive]')
      .and.include('_run("ALTER TYPE');
    expect(alembicHeads(["revision='a'\ndown_revision=None", "revision='b'\ndown_revision=None"])).to.deep.equal(['a', 'b']);
    expect(files('alembic', { alembicRevisions: ["revision='a'\ndown_revision=None", "revision='b'\ndown_revision=None"] })[0].content)
      .to.include('# TODO: the history has several heads');
  });

  it('writes a knex migration that does not read ? as a placeholder', () => {
    const [file] = files('knex');
    expect(file.path).to.equal('migrations/20261223101500_add_mood.js');
    expect(file.content).to.include('exports.config = { transaction: false };').and.include('knex.transaction(')
      .and.include(`DEFAULT '\\\\?'::text`).and.include('// DROP VIEW "s"."gone";');
    expect(files('knex', { knexTypeScript: true })[0].path).to.match(/\.ts$/);
  });

  it('writes a Rails migration', () => {
    const [file] = files('rails');
    expect(file.path).to.equal('db/migrate/20261223101500_add_mood.rb');
    expect(file.content).to.include('class AddMood < ActiveRecord::Migration[7.0]').and.include('disable_ddl_transaction!')
      .and.include("execute <<-'NEXQL_SQL'").and.include('def down').and.include('# DROP VIEW "s"."gone";');
  });

  it('keeps every line of a name or definition inside its comment, in every language', () => {
    const breaks = ['\n', '\r', '\r\n', '\u2028', '\u2029'];
    const hostile = breaks.map((b, i) => view(`v${i}${b}ESCAPED()`, `SELECT 1${b}ESCAPED()`));
    const input = { sourceSchema: 's', targetSchema: 't', current: schema({ objects: hostile, unsupported: hostile.map((h) => h.name) }), desired: schema() };
    for (const format of ['plain', 'flyway', 'knex', 'alembic', 'rails'] as const) {
      const up = renderMigrationFiles({
        ...planUpAndDown(input), format, name: 'x', date: new Date(0), sourceSchema: 's', targetSchema: 't',
      })[0].content.split(/def downgrade|def down|exports\.down/)[0];
      const loose = up.split(/\r\n|[\r\n\u2028\u2029]/).filter((l) => /^\s*("?ESCAPED)/.test(l));
      expect(loose, format).to.deep.equal([]);
      expect(up, format).to.include('ESCAPED()');
    }
  });

  it('offers the detected framework first', () => {
    const formats = migrationFormats(['prisma']);
    expect(formats.map((f) => f.id)).to.deep.equal(['prisma', 'plain', 'flyway']);
    for (const framework of MIGRATION_FRAMEWORKS) {
      expect(files(framework.id as MigrationFormat), framework.id).to.not.be.empty;
    }
  });

  it('keeps sibling files next to where the first one is saved', () => {
    const plain = relocateFiles(files('plain'), '/w/sql/mine.sql', 'plain').map((f) => f.path);
    expect(plain).to.deep.equal(['/w/sql/mine.sql', '/w/sql/mine.down.sql']);
    const unchanged = relocateFiles(files('plain'), '/w/20261223101500_add_mood.up.sql', 'plain').map((f) => f.path);
    expect(unchanged[1]).to.equal('/w/20261223101500_add_mood.down.sql');
    const prisma = relocateFiles(files('prisma'), '/w/prisma/migrations/20261223101500_add_mood_1/migration.sql', 'prisma');
    expect(prisma.map((f) => f.path)).to.include('/w/prisma/migrations/20261223101502_add_mood_3/down.sql');
  });
});
