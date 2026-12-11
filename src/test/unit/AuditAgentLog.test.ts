import { expect } from 'chai';
import {
  auditEntriesToCsv,
  buildAgentAuditEntry,
  buildAuditEntries,
  csvCell,
  filterAuditEntries,
  parseAuditLog,
  serializeEntries,
} from '../../features/audit/auditCore';

const at = new Date('2026-12-11T10:00:00Z');

describe('audit log: agent approvals', () => {
  it('builds an entry for a denial and keeps the reason', () => {
    const e = buildAgentAuditEntry(
      {
        actor: 'chat-agent',
        tool: 'execute_sql',
        decision: 'denied',
        reason: '  wrong table  ',
        classification: 'destructive',
        connection: 'prod',
        database: 'shop',
        environment: 'production',
        statement: 'DELETE FROM orders',
        estimate: { totalCost: 12.5, planRows: 1000 },
        dryRun: true,
      },
      at,
    );
    expect(e.source).to.equal('agent');
    expect(e.decision).to.equal('denied');
    expect(e.reason).to.equal('wrong table');
    expect(e.dryRun).to.equal(true);
    expect(e.at).to.equal('2026-12-11T10:00:00.000Z');
  });

  it('omits empty optional fields and truncates long SQL', () => {
    const e = buildAgentAuditEntry(
      { actor: 'mcp', tool: 'apply_ddl', decision: 'approved', classification: 'ddl', statement: 'x'.repeat(5000) },
      at,
    );
    expect(e).to.not.have.property('reason');
    expect(e).to.not.have.property('estimate');
    expect(e.statement).to.have.length(2000);
    expect(e.connection).to.equal('');
  });

  it('round-trips through JSONL and skips corrupt lines', () => {
    const a = buildAgentAuditEntry({ actor: 'mcp', tool: 'edit_row', decision: 'approved', classification: 'dml', statement: 'edit_row update on t' }, at);
    const text = serializeEntries([a]) + '{not json\n\n{"nope":1}\n';
    const parsed = parseAuditLog(text);
    expect(parsed).to.have.length(1);
    expect(parsed[0]).to.deep.equal(a);
  });

  it('filters by source and date; legacy lines count as notebook', () => {
    const agent = buildAgentAuditEntry({ actor: 'bot-agent', tool: 'execute_sql', decision: 'approved', classification: 'dml', statement: 'UPDATE t SET a=1 WHERE id=1' }, at);
    const [nb] = buildAuditEntries({ connectionName: 'p', host: 'h', database: 'd', environment: 'production' }, ['DROP TABLE t'], new Date('2026-12-01T00:00:00Z'));
    const all = [nb, agent];
    expect(filterAuditEntries(all, { source: 'agent' })).to.deep.equal([agent]);
    expect(filterAuditEntries(all, { source: 'notebook' })).to.deep.equal([nb]);
    expect(filterAuditEntries(all, { since: '2026-12-05T00:00:00Z' })).to.deep.equal([agent]);
    expect(filterAuditEntries(all, { until: '2026-12-05T00:00:00Z' })).to.deep.equal([nb]);
  });

  describe('csv export', () => {
    it('quotes commas, quotes and newlines', () => {
      expect(csvCell('a,b')).to.equal('"a,b"');
      expect(csvCell('say "hi"')).to.equal('"say ""hi"""');
      expect(csvCell('l1\nl2')).to.equal('"l1\nl2"');
      expect(csvCell(undefined)).to.equal('');
      expect(csvCell(0)).to.equal('0');
    });

    it('neutralises spreadsheet formulas', () => {
      expect(csvCell('=HYPERLINK("http://x")')).to.equal(`"'=HYPERLINK(""http://x"")"`);
      expect(csvCell('+1')).to.equal("'+1");
      expect(csvCell('@SUM(A1)')).to.equal("'@SUM(A1)");
    });

    it('writes a header and one row per entry for both sources', () => {
      const agent = buildAgentAuditEntry(
        { actor: 'chat-agent', tool: 'execute_sql', decision: 'denied', reason: 'no, wait', classification: 'dml', connection: 'c1', database: 'd1', environment: 'staging', statement: 'DELETE FROM t WHERE id = 1', estimate: { totalCost: 8.2, planRows: 1 } },
        at,
      );
      const [nb] = buildAuditEntries({ connectionName: 'p', host: 'db.local', database: 'd', environment: 'production' }, ['DROP TABLE t'], at);
      const lines = auditEntriesToCsv([nb, agent]).trimEnd().split('\r\n');
      expect(lines).to.have.length(3);
      expect(lines[0]).to.match(/^at,source,actor,tool,decision,reason,/);
      expect(lines[1]).to.include('notebook').and.include('DROP').and.include('db.local');
      expect(lines[2]).to.include('agent').and.include('chat-agent').and.include('denied').and.include('"no, wait"').and.include('8.2');
    });
  });
});
