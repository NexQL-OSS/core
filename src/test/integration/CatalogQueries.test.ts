/**
 * Every statistics and catalog query in core, checked against the server named by
 * DB_HOST/DB_PORT/DB_USER/DB_PASSWORD/DB_NAME. See support/catalogSql.ts.
 */
import * as path from 'path';
import { expect } from 'chai';
import { HealthSQL } from '../../commands/sql/health';
import * as MonitoringSQL from '../../commands/sql/monitoring';
import { QueryBuilder } from '../../commands/sql/helper';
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

  it(`all run on this server`, async () => {
    const executed: Executed[] = [];
    await drive(recordingClient(fixture.client, executed), fixture.version);
    const problems = await checkCatalogQueries({
      client: fixture.client,
      root: path.resolve(__dirname, '../..'),
      executed,
      values: VALUES,
      unavailable: fixture.version < 130_000 ? [...UNAVAILABLE, ...BEFORE_13] : UNAVAILABLE,
    });
    expect(problems.join('\n'), `PostgreSQL ${fixture.version}`).to.equal('');
  });
});
