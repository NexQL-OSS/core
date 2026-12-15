import { expect } from 'chai';
import { buildHealthViewModel, HealthLevel, HealthRaw, HealthSectionKey } from '../../features/health/healthModel';
import { renderHealthHtml } from '../../features/health/healthHtml';
import { collectHealth } from '../../providers/DatabaseHealthPanel';
import { HealthSQL } from '../../commands/sql/health';

/**
 * Behaviour the Database Health dashboard promises in CHANGELOG [Unreleased]:
 * the "What to do" list is ordered by severity, one failing check never blanks the
 * others, status is never colour alone, and the slow-statements check adapts to the
 * server (PostgreSQL 13 column rename, pg_stat_statements missing).
 */

const summary = {
  db_name: 'shop',
  db_size_bytes: '5368709120',
  connections_total: 12,
  connections_active: 2,
  idle_in_transaction: 0,
  max_connections: 100,
  cache_hit_pct: '99.62',
  xid_age: '12000000',
  xid_pct: '0.56',
  longest_xact_seconds: null,
  longest_pid: null,
};

const bloatRow = { schema: 'public', table_name: 'events', dead_rows: 90000, live_rows: 10000, dead_pct: 90, total_size: '1 GB' };
const unusedRow = { schema: 'public', table_name: 'events', index_name: 'events_old_idx', index_bytes: 1048576, index_size: '1024 kB' };
const fkRow = { constraint_name: 'fk_owner', table_name: 'events', columns: 'owner_id', references_table: 'users', table_size: '1 GB', suggested_index: 'CREATE INDEX ON events (owner_id)' };
const lockRow = { blocked_pid: 11, blocked_for: { seconds: 30 }, waiting_on: 'relation', blocked_query: 'UPDATE t', blocking_pid: 22, blocking_state: 'idle in transaction', blocking_txn_age: { minutes: 5 }, blocking_query: 'SELECT 1' };

function raw(over: Partial<HealthRaw> = {}): HealthRaw {
  return {
    database: 'shop',
    generatedAt: new Date('2026-01-01T00:00:00Z'),
    summary,
    bloat: [],
    unusedIndexes: [],
    fkNoIndex: [],
    locks: [],
    statements: { installed: true, rows: [] },
    errors: {},
    ...over,
  };
}

const RANK: Record<string, number> = { watch: 1, act: 2 };

describe('Health dashboard: "What to do" ordering', () => {
  const mixed = raw({
    // watch (tile)
    summary: { ...summary, cache_hit_pct: '97.0' },
    // watch, then act, then watch from the sections
    unusedIndexes: [unusedRow],
    locks: [lockRow],
    fkNoIndex: [fkRow],
    // act (a tile that comes before the lock finding)
    bloat: [bloatRow],
  });

  it('lists every act finding before any watch finding', () => {
    const levels = buildHealthViewModel(mixed).findings.map(f => f.level);
    expect(levels).to.include('act').and.to.include('watch');
    for (let i = 1; i < levels.length; i++) {
      expect(RANK[levels[i - 1]], `${levels.join(',')}`).to.be.at.least(RANK[levels[i]]);
    }
  });

  it('keeps tiles first, then sections, among findings of the same severity', () => {
    const titles = buildHealthViewModel(mixed).findings.map(f => `${f.level}:${f.section}`);
    expect(titles).to.deep.equal([
      'act:bloat',
      'act:locks',
      'watch:summary',
      'watch:unusedIndexes',
      'watch:fkNoIndex',
    ]);
  });

  it('puts a stale transaction (act) ahead of a low cache hit ratio (watch) however they were found', () => {
    const vm = buildHealthViewModel(raw({ summary: { ...summary, cache_hit_pct: '97.0', longest_xact_seconds: 7200, longest_pid: 99 } }));
    expect(vm.findings.map(f => f.level)).to.deep.equal(['act', 'watch']);
    expect(vm.findings[0].title).to.contain('open for');
    expect(vm.overall).to.equal('act');
  });

  it('has no findings at all for a healthy database', () => {
    expect(buildHealthViewModel(raw()).findings).to.deep.equal([]);
  });
});

describe('Health dashboard: one unavailable check does not block the others', () => {
  const rows = {
    summary: [summary],
    bloat: [bloatRow],
    unusedIndexes: [unusedRow],
    fkNoIndex: [fkRow],
    locks: [lockRow],
  };
  // Which template each section runs, so a stub can fail exactly one of them.
  const sqlFor: Record<Exclude<HealthSectionKey, 'statements'>, string> = {
    summary: HealthSQL.summary(),
    bloat: HealthSQL.tableBloat(),
    unusedIndexes: HealthSQL.unusedIndexes(),
    fkNoIndex: HealthSQL.foreignKeysWithoutIndex(),
    locks: HealthSQL.blockingLocks(),
  };
  const keys = Object.keys(sqlFor) as Array<keyof typeof sqlFor>;

  function client(failing: string | undefined) {
    return {
      query: async (sql: string) => {
        if (sql === failing) {
          throw new Error('permission denied');
        }
        for (const key of keys) {
          if (sql === sqlFor[key]) {
            return { rows: rows[key] };
          }
        }
        if (sql === HealthSQL.statementsExtensionCheck()) {
          return { rows: [{ installed: true }] };
        }
        if (sql.includes('server_version_num')) {
          return { rows: [{ server_version_num: '160000' }] };
        }
        return { rows: [{ query: 'select 1', calls: 3, total_ms: 9, mean_ms: 3 }] };
      },
    };
  }

  for (const failed of keys) {
    it(`still reports every other check when ${failed} fails`, async () => {
      const data = await collectHealth(client(sqlFor[failed]), 'shop');
      expect(Object.keys(data.errors!)).to.deep.equal([failed]);

      const vm = buildHealthViewModel(data);
      const broken = failed === 'summary' ? vm.tiles : vm.sections.filter(s => s.key === failed);
      expect(broken.every(b => ('error' in b ? b.error : b.level === 'unknown'))).to.equal(true);

      // Every other check produced its normal result.
      for (const sec of vm.sections.filter(s => s.key !== failed && s.key !== 'statements')) {
        expect(sec.error, sec.key).to.equal(undefined);
        expect(sec.items.length || vm.blocked.length, sec.key).to.be.greaterThan(0);
      }
      const statements = vm.sections.find(s => s.key === 'statements')!;
      expect(statements.error).to.equal(undefined);
      expect(statements.items).to.have.length(1);

      // And their findings are still in the list.
      const expectedSections = keys.filter(k => k !== failed && k !== 'summary');
      for (const section of expectedSections) {
        expect(vm.findings.map(f => f.section), `finding for ${section}`).to.include(section);
      }
    });
  }

  it('records a failing slow-statements check without touching the rest', async () => {
    const stub = client(undefined);
    const data = await collectHealth(
      { query: async (sql: string) => (sql.includes('FROM pg_stat_statements') ? Promise.reject(new Error('relation does not exist')) : stub.query(sql)) },
      'shop',
    );
    expect(Object.keys(data.errors!)).to.deep.equal(['statements']);
    const vm = buildHealthViewModel(data);
    expect(vm.sections.find(s => s.key === 'statements')!.error).to.contain('relation does not exist');
    expect(vm.sections.find(s => s.key === 'locks')!.level).to.equal('act');
  });
});

describe('Health dashboard: status is never colour alone', () => {
  const opts = { nonce: 'n', cspSource: 'vscode-resource:' };
  // One of each level: ok (healthy tiles), watch (unused index), act (lock), unknown (failed bloat check).
  const html = renderHealthHtml(
    buildHealthViewModel(raw({ unusedIndexes: [unusedRow], locks: [lockRow], bloat: undefined, errors: { bloat: 'boom' } })),
    opts,
  );

  it('gives every status chip a symbol and a word', () => {
    const chips = html.match(/<span class="chip lvl-[a-z]+">/g) ?? [];
    expect(chips.length).to.be.greaterThan(5);
    const wellFormed = html.match(/<span class="chip lvl-[a-z]+"><span class="glyph" aria-hidden="true">\S<\/span>[A-Za-z][^<]*<\/span>/g) ?? [];
    expect(wellFormed.length).to.equal(chips.length);
  });

  const expected: Array<[HealthLevel, string, string]> = [
    ['ok', '✓', 'Healthy'],
    ['watch', '!', 'Watch'],
    ['act', '✕', 'Act now'],
    ['unknown', '–', 'Unknown'],
  ];
  for (const [level, glyph, word] of expected) {
    it(`shows ${level} as "${glyph} ${word}"`, () => {
      expect(html).to.contain(`<span class="chip lvl-${level}"><span class="glyph" aria-hidden="true">${glyph}</span>${word}</span>`);
    });
  }

  it('names each cancel button after the session it would cancel', () => {
    expect(html).to.contain('aria-label="Copy cancel SQL for pid 22"');
  });

  it('puts a chip on every tile that has a judged level', () => {
    const tiles = html.split('<div class="tile ').slice(1);
    expect(tiles.length).to.equal(5);
    for (const tile of tiles) {
      const level = /^lvl-([a-z]+)-edge/.exec(tile)![1];
      if (level !== 'unknown') {
        expect(tile, `tile with level ${level}`).to.contain('class="tile-status"');
      }
    }
  });
});

describe('Health dashboard: slow statements adapt to the server', () => {
  function client(opts: { installed: boolean; versionNum?: string }) {
    const seen: string[] = [];
    return {
      seen,
      query: async (sql: string) => {
        seen.push(sql);
        if (sql === HealthSQL.statementsExtensionCheck()) {
          return { rows: [{ installed: opts.installed }] };
        }
        if (sql.includes('server_version_num')) {
          if (opts.versionNum === undefined) {
            throw new Error('no version');
          }
          return { rows: [{ server_version_num: opts.versionNum }] };
        }
        return { rows: [] };
      },
    };
  }
  const ranStatementsQuery = (seen: string[]) => seen.some(s => s.includes('FROM pg_stat_statements'));

  it('reads total_time on PostgreSQL 12 and total_exec_time on 13 and later', async () => {
    for (const [versionNum, wanted, unwanted] of [
      ['120009', 'total_time', 'total_exec_time'],
      ['129999', 'total_time', 'total_exec_time'],
      ['130000', 'total_exec_time', 'total_time'],
      ['170002', 'total_exec_time', 'total_time'],
    ] as const) {
      const c = client({ installed: true, versionNum });
      await collectHealth(c, 'shop');
      const sql = c.seen.find(s => s.includes('FROM pg_stat_statements'))!;
      expect(sql, versionNum).to.match(new RegExp(`\\b${wanted}\\b`));
      expect(sql, versionNum).to.not.match(new RegExp(`\\b${unwanted}\\b`));
    }
  });

  it('falls back to the pre-13 column names when the version cannot be read', async () => {
    const c = client({ installed: true });
    const data = await collectHealth(c, 'shop');
    expect(data.errors).to.deep.equal({});
    expect(c.seen.find(s => s.includes('FROM pg_stat_statements'))).to.match(/\btotal_time\b/);
  });

  it('does not query pg_stat_statements when the extension is missing', async () => {
    const c = client({ installed: false, versionNum: '160000' });
    const data = await collectHealth(c, 'shop');
    expect(ranStatementsQuery(c.seen)).to.equal(false);
    expect(data.statements).to.deep.equal({ installed: false, rows: [] });
    expect(data.errors).to.deep.equal({});
  });

  it('shows how to enable it, without raising a finding or lowering the overall status', () => {
    const vm = buildHealthViewModel(raw({ statements: { installed: false, rows: [] } }));
    const sec = vm.sections.find(s => s.key === 'statements')!;
    expect(sec.level).to.equal('unknown');
    expect(sec.headline).to.contain('not installed');
    expect(sec.empty).to.contain('CREATE EXTENSION pg_stat_statements');
    expect(vm.findings).to.deep.equal([]);
    expect(vm.overall).to.equal('ok');
    expect(renderHealthHtml(vm, { nonce: 'n', cspSource: 'x' })).to.contain('shared_preload_libraries');
  });
});
