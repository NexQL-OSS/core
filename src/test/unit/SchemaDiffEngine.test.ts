import { expect } from 'chai';
import { buildMigrationStatements, computeSchemaDiff } from '../../features/schemaDiff/SchemaDiffEngine';
import type { SchemaSnapshot, TableSnapshot } from '../../features/schemaDiff/schemaDiffTypes';

function table(
  name: string,
  schema: string,
  columns: TableSnapshot['columns'],
  constraints: TableSnapshot['constraints'] = [],
  indexes: TableSnapshot['indexes'] = [],
): TableSnapshot {
  return { name, schema, columns, constraints, indexes };
}

describe('SchemaDiffEngine', () => {
  describe('computeSchemaDiff', () => {
    it('returns empty when both snapshots have no tables', () => {
      const a: SchemaSnapshot = { tables: [] };
      const b: SchemaSnapshot = { tables: [] };
      expect(computeSchemaDiff(a, b)).to.deep.equal([]);
    });

    it('detects table added only in target', () => {
      const source: SchemaSnapshot = { tables: [] };
      const target: SchemaSnapshot = {
        tables: [
          table('t1', 'public', [
            {
              column_name: 'id',
              data_type: 'integer',
              not_null: true,
              default_value: null,
              ordinal: 1,
            },
          ]),
        ],
      };
      const diffs = computeSchemaDiff(source, target);
      expect(diffs).to.have.lengthOf(1);
      expect(diffs[0].name).to.equal('t1');
      expect(diffs[0].status).to.equal('added');
      expect(diffs[0].columnDiffs[0].status).to.equal('added');
    });

    it('detects column type change', () => {
      const colA = {
        column_name: 'x',
        data_type: 'integer',
        not_null: false,
        default_value: null,
        ordinal: 1,
      };
      const colB = { ...colA, data_type: 'bigint' };
      const source: SchemaSnapshot = {
        tables: [table('t1', 'public', [colA])],
      };
      const target: SchemaSnapshot = {
        tables: [table('t1', 'public', [colB])],
      };
      const diffs = computeSchemaDiff(source, target);
      expect(diffs[0].status).to.equal('changed');
      const cd = diffs[0].columnDiffs.find((c) => c.name === 'x');
      expect(cd?.status).to.equal('changed');
    });
  });

  describe('buildMigrationStatements', () => {
    const cases: Array<{
      title: string;
      sourceSchema: string;
      targetSchema: string;
      build: () => ReturnType<typeof computeSchemaDiff>;
      expectSnippet: string;
    }> = [
      {
        title: 'ADD COLUMN in changed table',
        sourceSchema: 'public',
        targetSchema: 'public',
        build: () =>
          computeSchemaDiff(
            { tables: [table('t1', 'public', [])] },
            {
              tables: [
                table('t1', 'public', [
                  {
                    column_name: 'n',
                    data_type: 'text',
                    not_null: false,
                    default_value: null,
                    ordinal: 1,
                  },
                ]),
              ],
            },
          ),
        expectSnippet: 'ADD COLUMN "n"',
      },
      {
        title: 'CREATE TABLE for new table in target',
        sourceSchema: 'app',
        targetSchema: 'app',
        build: () =>
          computeSchemaDiff({ tables: [] }, {
            tables: [
              table(
                'new_t',
                'app',
                [
                  {
                    column_name: 'id',
                    data_type: 'uuid',
                    not_null: true,
                    default_value: null,
                    ordinal: 1,
                  },
                ],
                [],
                [],
              ),
            ],
          }),
        expectSnippet: 'CREATE TABLE "app"."new_t"',
      },
    ];

    for (const { title, sourceSchema, targetSchema, build, expectSnippet } of cases) {
      it(title, () => {
        const sql = buildMigrationStatements(sourceSchema, targetSchema, build()).join('\n');
        expect(sql).to.include(expectSnippet);
      });
    }
  });
});

describe('SchemaDiffEngine migration script', () => {
  const column = (name: string, extra: Partial<TableSnapshot['columns'][number]> = {}) => ({
    column_name: name, data_type: 'integer', not_null: false, default_value: null, ordinal: 1, ...extra,
  });
  const pk = { name: 't_pkey', type: 'PRIMARY KEY', definition: 'PRIMARY KEY (id)' };
  const unique = { name: 't_code_key', type: 'UNIQUE', definition: 'UNIQUE (code)' };
  const check = { name: 't_check', type: 'CHECK', definition: 'CHECK ((id > 0))' };
  const fk = {
    name: 'u_t_fk', type: 'FOREIGN KEY', definition: 'FOREIGN KEY (t_id) REFERENCES t(id)',
    references: { table: 't', index: 't_pkey', partitioned: false },
  };
  const index = { name: 't_idx', definition: 'USING btree (code) WHERE (code > 0)', is_unique: false, is_primary: false };
  const script = (source: SchemaSnapshot, target: SchemaSnapshot, from = 'src', to = 'tgt') =>
    buildMigrationStatements(from, to, computeSchemaDiff(source, target)).join('\n');
  const inOrder = (sql: string, ...parts: string[]) => {
    const positions = parts.map((p) => sql.indexOf(p));
    expect(positions, `missing one of ${parts.join(' | ')} in\n${sql}`).to.not.include(-1);
    expect(positions, sql).to.deep.equal([...positions].sort((a, b) => a - b));
  };

  it('gives a new table its keys, checks and indexes, with foreign keys after all tables', () => {
    const sql = script({ tables: [] }, {
      tables: [
        table('u', 'tgt', [column('t_id')], [fk]),
        table('t', 'tgt', [column('id'), column('code')], [unique, check, pk], [index]),
      ],
    });
    inOrder(sql, 'CREATE TABLE "src"."u"', 'CREATE TABLE "src"."t"', 'ADD CONSTRAINT "t_code_key"',
      'ADD CONSTRAINT "t_pkey"', 'ADD CONSTRAINT "t_check"', 'CREATE INDEX "t_idx" ON "src"."t" USING btree',
      'ADD CONSTRAINT "u_t_fk"');
  });

  it('puts the compared schema on the search path and rewrites no schema names', () => {
    const literal = column('c', { data_type: 'text', default_value: "'tgt.c'::text" as any });
    const sql = script({ tables: [] }, { tables: [table('t', 'tgt', [literal])] });
    inOrder(sql, 'SET LOCAL search_path TO "src";', "DEFAULT 'tgt.c'::text");
    expect(script({ tables: [] }, { tables: [table('t', 'public', [literal])] }, 'src', 'public'))
      .to.include('SET LOCAL search_path TO "src", public;');
  });

  it('quotes mixed-case names and names containing quotes', () => {
    const sql = script({ tables: [] }, { tables: [table('My "T"', 'Tgt', [column('Id')])] }, 'My Schema', 'Tgt');
    expect(sql).to.include('CREATE TABLE "My Schema"."My ""T""" (\n  "Id" integer');
  });

  it('writes generated and identity columns', () => {
    const sql = script({ tables: [] }, {
      tables: [table('t', 'tgt', [
        column('a', { identity: 'a', not_null: true, identity_options: ['START WITH 5'] }),
        column('d', { identity: 'd', not_null: true }),
        column('s', { generated: 's', generation_expression: '(a * 2)' }),
        column('v', { generated: 'v', generation_expression: '(a * 3)' }),
      ])],
    });
    expect(sql).to.include('"a" integer GENERATED ALWAYS AS IDENTITY (START WITH 5) NOT NULL');
    expect(sql).to.include('"d" integer GENERATED BY DEFAULT AS IDENTITY NOT NULL');
    expect(sql).to.include('"s" integer GENERATED ALWAYS AS ((a * 2)) STORED');
    expect(sql).to.include('"v" integer GENERATED ALWAYS AS ((a * 3)) VIRTUAL');
    expect(sql).to.not.include('DEFAULT (a');
  });

  it('changes a generation expression in place only from PostgreSQL 17', () => {
    const snapshot = (expression: string, serverVersion: number): SchemaSnapshot => ({
      serverVersion,
      tables: [table('t', 'src', [column('s', { generated: 's', generation_expression: expression })])],
    });
    expect(script(snapshot('1', 170000), snapshot('2', 170000))).to.include('ALTER COLUMN "s" SET EXPRESSION AS (2);');
    const older = script(snapshot('1', 160000), snapshot('2', 160000));
    expect(older).to.include('-- Before PostgreSQL 17').and.not.include('SET EXPRESSION');
  });

  it('turns a changed constraint and index into a drop and a create', () => {
    const sql = script(
      { tables: [table('t', 'src', [], [check], [index])] },
      { tables: [table('t', 'tgt', [], [{ ...check, definition: 'CHECK ((id > 1))' }], [{ ...index, is_unique: true }])] },
    );
    inOrder(sql, 'ALTER TABLE "src"."t"\n  DROP CONSTRAINT "t_check";', 'ADD CONSTRAINT "t_check" CHECK ((id > 1));');
    inOrder(sql, 'DROP INDEX "src"."t_idx";', 'CREATE UNIQUE INDEX "t_idx" ON "src"."t"');
    expect(sql).to.not.include('-- DROP');
  });

  it('drops and restores an unchanged foreign key around the key it depends on', () => {
    const users = table('u', 'src', [], [fk]);
    const sql = script(
      { tables: [table('t', 'src', [], [pk]), users] },
      { tables: [table('t', 'tgt', [], [{ ...pk, definition: 'PRIMARY KEY (id) INCLUDE (code)' }]), users] },
    );
    inOrder(sql, 'DROP CONSTRAINT "u_t_fk";', 'DROP CONSTRAINT "t_pkey";', 'ADD CONSTRAINT "t_pkey"',
      'ADD CONSTRAINT "u_t_fk"');
  });

  it('leaves other drops commented out, foreign keys before keys and tables last', () => {
    const sql = script(
      { tables: [table('t', 'src', [column('gone')], [pk, check], [index]), table('u', 'src', [], [fk])] },
      { tables: [table('t', 'tgt', [])] },
    );
    inOrder(sql, '--   DROP CONSTRAINT "u_t_fk"', '--   DROP CONSTRAINT "t_pkey"', '--   DROP COLUMN "gone"',
      '-- DROP TABLE "src"."u"');
    expect(sql).to.include('-- DROP INDEX "src"."t_idx";');
    for (const line of sql.split('\n').filter((l) => l.includes('DROP'))) {
      expect(line).to.match(/^--/);
    }
  });

  it('names partitioned tables in a comment instead of leaving them out', () => {
    const sql = script({ tables: [] }, {
      tables: [table('u', 'tgt', [column('t_id')], [{ ...fk, references: { ...fk.references, partitioned: true } }])],
      partitionedTables: [{ name: 't', partitionKey: 'RANGE (id)', partitions: ['t_1', 't_2'] }],
    });
    expect(sql).to.include('-- Not compared: "t" is a partitioned table (RANGE (id); partitions: t_1, t_2).');
    expect(sql).to.include('-- Not applied: references a partitioned table.\n-- ALTER TABLE "src"."u"');
  });
});
