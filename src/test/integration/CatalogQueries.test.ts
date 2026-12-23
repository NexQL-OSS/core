/**
 * Every statistics and catalog query in core, checked against the server named by
 * DB_HOST/DB_PORT/DB_USER/DB_PASSWORD/DB_NAME. See support/catalogSql.ts.
 */
import * as path from 'path';
import { expect } from 'chai';
import { HealthSQL } from '../../commands/sql/health';
import * as MonitoringSQL from '../../commands/sql/monitoring';
import { MaintenanceTemplates, QueryBuilder } from '../../commands/sql/helper';
import { TableSQL } from '../../commands/sql/tables';
import { explainIoOption } from '../../lib/postgresServerVersion';
import { versionKeywords } from '../../providers/completion/versionKeywords';
import { analyzeDdlLockRisk } from '../../services/ddlLockRisk';
import { indexAdvisorSql } from '../../commands/indexAdvisor';
import { TablePropertiesPanel } from '../../features/tables/properties/tableProperties';
import { SqlCompletionProvider } from '../../providers/SqlCompletionProvider';
import { checkCatalogQueries, Executed, recordingClient } from './support/catalogSql';
import { CatalogFixture, createCatalogFixture } from './support/catalogFixture';

const VALUES: Record<string, string> = {
  'commands/sql/monitoring.ts|dbFilter': 'current_database()',
  'commands/sql/helper.ts|dbFilter': 'WHERE datname = current_database()',
  'commands/sql/helper.ts|isPartitionExpr': 'c.relispartition AS is_partition',
  "commands/sql/health.ts|schemaPredicate('schemaname', options.schema)": 'true',
  "commands/sql/health.ts|schemaPredicate('s.schemaname', options.schema)": 'true',
  "commands/sql/health.ts|schemaPredicate('n.nspname', options.schema)": 'true',
  'providers/SqlCompletionProvider.ts|tableWhere': "c.relkind = 'r'",
  'services/DdlViewerService.ts|quoteIdent(target.objectName!)': 'parent_seq',
};

const UNAVAILABLE = [
  { match: /p\.proisagg/, reason: 'fallback for PostgreSQL 10 and older' },
];

/** Static snippet text that says it needs PostgreSQL 13, where the columns were renamed. */
const BEFORE_13 = [{ match: /LEFT\(query, 100\) as query,\s+calls, ROUND\(mean_exec_time/, reason: 'snippet labelled PostgreSQL 13+' }];

/** Queries whose SQL depends on the server version or on arguments. */
async function drive(client: any, version: number): Promise<void> {
  const statements = [
    HealthSQL.summary(),
    HealthSQL.overview(),
    HealthSQL.tableBloat({ schema: 'fix' }),
    HealthSQL.unusedIndexes(),
    HealthSQL.foreignKeysWithoutIndex(),
    HealthSQL.blockingLocks(),
    HealthSQL.statementsExtensionCheck(),
    HealthSQL.slowStatements(version),
    MonitoringSQL.runningQueries(),
    MonitoringSQL.blockingLocks(),
    MonitoringSQL.connectionStates(),
    MonitoringSQL.cacheHitRatio(),
    MonitoringSQL.slowQueries(10, version),
    QueryBuilder.schemaObjectCounts('fix', version),
    (SqlCompletionProvider as any).buildCatalogObjectsSql(version),
    indexAdvisorSql.slowQueries(version),
    indexAdvisorSql.allStatements(version),
    ...(version >= 190_000 ? [MonitoringSQL.repackProgress()] : []),
  ];
  for (const sql of statements) {
    await client.query(sql).catch(() => undefined);
  }
}

describe('core catalog and statistics queries', function () {
  this.timeout(120_000);
  let fixture: CatalogFixture;

  before(async () => {
    fixture = await createCatalogFixture('core_catalog');
  });

  after(async () => {
    await fixture?.drop();
  });

  it('names the NOT NULL constraints PostgreSQL 18 lists', async () => {
    const { rows } = await fixture.client.query(
      `SELECT conname FROM pg_constraint WHERE conrelid = 'fix.parent'::regclass AND contype = 'n' ORDER BY 1`,
    );
    expect(rows.length > 0, 'listed from 18').to.equal(fixture.version >= 180_000);
    expect((TablePropertiesPanel as any).getConstraintType('n')).to.equal('Not Null');
  });

  it('runs the maintenance SQL generated for this version, uncommented lines included', async () => {
    const script = TableSQL.vacuum('fix', 'parent', fixture.version);
    const statements = script.split('\n').map((l) => l.replace(/^-- (?=(VACUUM|REPACK) )/, '')).filter((l) => /^(VACUUM|REPACK) /.test(l));
    statements.push(MaintenanceTemplates.vacuumFull('fix', 'parent', fixture.version).split('\n')[1]);
    expect(statements.some((s) => s.startsWith('REPACK'))).to.equal(fixture.version >= 190_000);
    expect(statements.some((s) => /^VACUUM (\(FULL|FULL)/.test(s))).to.equal(fixture.version < 190_000);
    for (const sql of statements) {
      await fixture.client.query(sql);
    }
    const safer = analyzeDdlLockRisk('REPACK fix.parent')[0].saferSql!;
    if (fixture.version >= 190_000) {
      await fixture.client.query(safer);
    }
  });

  it('accepts the version-specific completions and EXPLAIN options on this server', async () => {
    const { client, version } = fixture;
    const offered = (text: string) => versionKeywords(text, version).map((k) => k.label);
    const run = async (sql: string) => {
      await client.query('BEGIN');
      try {
        await client.query(sql);
      } finally {
        await client.query('ROLLBACK');
      }
    };
    await run(`EXPLAIN (FORMAT JSON, ANALYZE, BUFFERS, VERBOSE${explainIoOption(version)}) SELECT * FROM fix.parent`);
    const upsert = `INSERT INTO fix.parent (name) VALUES ('n1') ON CONFLICT (name) `;
    if (offered(upsert).includes('DO SELECT')) {
      await run(`${upsert}DO SELECT RETURNING *`);
    }
    if (offered(`${upsert}DO NOTHING RETURNING `).includes('old.*')) {
      await run(`${upsert}DO NOTHING RETURNING old.*, new.*`);
    }
    if (offered('SELECT first_value(name) ').includes('IGNORE NULLS')) {
      await run('SELECT first_value(name) IGNORE NULLS OVER (), lag(name) RESPECT NULLS OVER (ORDER BY id) FROM fix.parent');
    }
    if (offered('CREATE TABLE fix.v18 (a int, b int ').includes('GENERATED ALWAYS AS (...) VIRTUAL')) {
      await run('CREATE TABLE fix.v18 (a int, b int GENERATED ALWAYS AS (a * 2) VIRTUAL)');
    }
    expect(offered('').includes('REPACK')).to.equal(version >= 190_000);
  });

  it(`all run on this server`, async () => {
    const executed: Executed[] = [];
    await drive(recordingClient(fixture.client, executed), fixture.version);
    const problems = await checkCatalogQueries({
      client: fixture.client,
      root: path.resolve(__dirname, '../..'),
      executed,
      values: VALUES,
      unavailable: [
        ...UNAVAILABLE,
        ...(fixture.version < 130_000 ? BEFORE_13 : []),
        ...(fixture.version < 190_000 ? [{ match: /pg_stat_progress_repack/, reason: 'PostgreSQL 19+' }] : []),
      ],
    });
    expect(problems.join('\n'), `PostgreSQL ${fixture.version}`).to.equal('');
  });
});
