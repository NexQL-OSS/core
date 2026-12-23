import { expect } from 'chai';
import { MaintenanceTemplates } from '../../commands/sql/helper';
import { TableSQL } from '../../commands/sql/tables';
import { buildHealthViewModel } from '../../features/health/healthModel';
import { explainIoOption } from '../../lib/postgresServerVersion';
import { versionKeywords } from '../../providers/completion/versionKeywords';
import { analyzeDdlLockRisk } from '../../services/ddlLockRisk';
import { analyzeDryRun } from '../../services/dryRun/dryRunAnalyzer';
import { SqlSafetyAnalyzer } from '../../services/sqlSafety';

describe('PostgreSQL 18 and 19 features', () => {
  it('offers REPACK instead of VACUUM FULL only from 19', () => {
    for (const version of [0, 180_000]) {
      expect(TableSQL.vacuum('s', 't', version)).to.contain('VACUUM (FULL').and.not.contain('REPACK');
      expect(MaintenanceTemplates.vacuumFull('s', 't', version)).to.contain('VACUUM FULL s.t;');
    }
    expect(TableSQL.vacuum('s', 't', 190_000)).to.contain('REPACK (CONCURRENTLY').and.not.contain('VACUUM (FULL');
    expect(MaintenanceTemplates.vacuumFull('s', 't', 190_000)).to.contain('REPACK s.t;');
  });

  it('words the health report advice for the server version', () => {
    const advice = (serverVersionNum: number) =>
      JSON.stringify(buildHealthViewModel({ database: 'd', generatedAt: new Date(), serverVersionNum }));
    expect(advice(180_000)).to.contain('VACUUM FULL').and.not.contain('REPACK');
    expect(advice(190_000)).to.contain('REPACK (CONCURRENTLY)').and.not.contain('VACUUM FULL');
  });

  it('warns about REPACK and suggests CONCURRENTLY', () => {
    const safer = (sql: string) => analyzeDdlLockRisk(sql)[0]?.saferSql;
    expect(safer('REPACK s.t')).to.equal('REPACK (CONCURRENTLY) s.t');
    expect(safer('REPACK (VERBOSE) t')).to.equal('REPACK (CONCURRENTLY, VERBOSE) t');
    expect(analyzeDdlLockRisk('REPACK')[0].saferSql).to.equal(undefined);
    expect(analyzeDdlLockRisk('REPACK (CONCURRENTLY false) t')[0].saferSql).to.equal(undefined);
    expect(analyzeDdlLockRisk('REPACK (CONCURRENTLY) t')).to.deep.equal([]);
    expect(analyzeDdlLockRisk('VACUUM FULL t')[0].message).to.contain('REPACK');
  });

  it('treats REPACK and VACUUM as writes', () => {
    const analyzer = SqlSafetyAnalyzer.getInstance();
    for (const sql of ['REPACK t', 'REPACK (CONCURRENTLY) t', 'VACUUM t', 'VACUUM FULL t']) {
      expect(analyzer.isReadOnlyQuery(sql), sql).to.equal(false);
    }
  });

  it('does not dry-run REPACK outside what a transaction allows', () => {
    expect(JSON.stringify(analyzeDryRun('REPACK (CONCURRENTLY) t'))).to.contain('non-transactional');
    expect(JSON.stringify(analyzeDryRun('REPACK'))).to.contain('non-transactional');
  });

  it('adds the EXPLAIN IO option only from 19', () => {
    expect(explainIoOption(180_000)).to.equal('');
    expect(explainIoOption(190_000)).to.equal(', IO');
  });

  it('offers completions by server version', () => {
    const labels = (text: string, version: number) => versionKeywords(text, version).map((k) => k.label);
    const conflict = 'INSERT INTO t VALUES (1) ON CONFLICT (id) ';
    const returning = 'UPDATE t SET a = 1 RETURNING ';
    const nulls = 'SELECT lag(a, 1) ';
    expect(labels('REP', 190_000)).to.include('REPACK (CONCURRENTLY)');
    expect(labels('SELECT 1; ', 190_000)).to.include('REPACK');
    expect(labels('REP', 180_000)).to.deep.equal([]);
    expect(labels(conflict, 190_000)).to.include('DO SELECT');
    expect(labels(conflict, 180_000)).to.include('DO NOTHING').and.not.include('DO SELECT');
    expect(labels('INSERT INTO t VALUES (1) ON CONFLICT ', 190_000)).to.not.include('DO SELECT');
    expect(labels(returning, 180_000)).to.include('old.*');
    expect(labels(returning, 170_000)).to.deep.equal([]);
    expect(labels(nulls, 190_000)).to.include('IGNORE NULLS');
    expect(labels(nulls, 180_000)).to.deep.equal([]);
    expect(labels('ALTER TABLE t ADD COLUMN b int ', 180_000)).to.include('GENERATED ALWAYS AS (...) VIRTUAL');
    expect(labels('EXPLAIN (ANALYZE, ', 190_000)).to.include('IO');
    for (const text of ['', conflict, returning, nulls]) {
      expect(labels(text, 0)).to.not.include.members(['REPACK', 'DO SELECT', 'old.*', 'IGNORE NULLS']);
    }
  });
});
