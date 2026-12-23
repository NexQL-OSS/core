// ---------------------------------------------------------------------------
// Pure audit-log logic: statement classification and JSONL entry shaping.
// No VS Code / fs deps, so it is fully unit-testable. AuditLogService wraps
// this with license gating and file persistence.
// ---------------------------------------------------------------------------

export type AuditKind = 'ddl' | 'destructive-dml' | 'other';

export interface AuditEntry {
  at: string; // ISO timestamp
  connection: string;
  host: string;
  database: string;
  environment: string;
  kind: Exclude<AuditKind, 'other'>;
  verb: string;
  statement: string;
}

const DDL_VERBS = /^\s*(CREATE|ALTER|DROP|TRUNCATE|GRANT|REVOKE|COMMENT|REINDEX|VACUUM|CLUSTER|REPACK)\b/i;
const DESTRUCTIVE_DML_VERBS = /^\s*(DELETE|UPDATE|MERGE)\b/i;
const MAX_STATEMENT_CHARS = 2000;

/** Strip leading SQL comments so the classifying verb is the first real token. */
function stripLeadingComments(sql: string): string {
  let s = sql;
  for (;;) {
    const trimmed = s.replace(/^\s+/, '');
    if (trimmed.startsWith('--')) {
      const nl = trimmed.indexOf('\n');
      if (nl === -1) { return ''; }
      s = trimmed.slice(nl + 1);
    } else if (trimmed.startsWith('/*')) {
      const end = trimmed.indexOf('*/');
      if (end === -1) { return ''; }
      s = trimmed.slice(end + 2);
    } else {
      return trimmed;
    }
  }
}

/** Classify a statement for audit purposes. TRUNCATE counts as DDL (it takes ACCESS EXCLUSIVE). */
export function classifyStatement(sql: string): { kind: AuditKind; verb: string } {
  const body = stripLeadingComments(sql);
  const ddl = DDL_VERBS.exec(body);
  if (ddl) {
    return { kind: 'ddl', verb: ddl[1].toUpperCase() };
  }
  const dml = DESTRUCTIVE_DML_VERBS.exec(body);
  if (dml) {
    return { kind: 'destructive-dml', verb: dml[1].toUpperCase() };
  }
  return { kind: 'other', verb: '' };
}

/** Only production-tagged connections are audited, and only schema/data-changing verbs. */
export function shouldAudit(environment: string | undefined, kind: AuditKind): boolean {
  return environment === 'production' && kind !== 'other';
}

export interface AuditContext {
  connectionName: string;
  host: string;
  database: string;
  environment: string;
}

/** Build entries for the auditable statements in an executed batch. */
export function buildAuditEntries(
  ctx: AuditContext,
  statements: string[],
  now: Date = new Date(),
): AuditEntry[] {
  const entries: AuditEntry[] = [];
  for (const stmt of statements) {
    const { kind, verb } = classifyStatement(stmt);
    if (!shouldAudit(ctx.environment, kind)) { continue; }
    entries.push({
      at: now.toISOString(),
      connection: ctx.connectionName,
      host: ctx.host,
      database: ctx.database,
      environment: ctx.environment,
      kind: kind as Exclude<AuditKind, 'other'>,
      verb,
      statement: stmt.trim().slice(0, MAX_STATEMENT_CHARS),
    });
  }
  return entries;
}

/** One JSONL line per entry, newline-terminated, ready to append. */
export function serializeEntries(entries: ReadonlyArray<object>): string {
  return entries.map((e) => JSON.stringify(e)).join('\n') + (entries.length ? '\n' : '');
}

// ---------------------------------------------------------------------------
// Agent approvals: every write the chat agent or an MCP tool asked to run, with the
// user's decision. Unlike notebook entries these are recorded for every environment,
// approved or denied, because a denial (and why) is part of the trail.
// ---------------------------------------------------------------------------

export type AgentActor = 'chat-agent' | 'bot-agent' | 'mcp' | 'query-studio';
export type AgentDecision = 'approved' | 'denied' | 'cancelled';

export interface AgentAuditEntry {
  at: string;
  source: 'agent';
  actor: AgentActor;
  /** Tool the agent called, e.g. `execute_sql`, `apply_ddl`. */
  tool: string;
  decision: AgentDecision;
  /** Free text the user typed when denying; echoed back to the agent as the tool result. */
  reason?: string;
  classification: 'ddl' | 'dml' | 'destructive' | 'read';
  connection: string;
  database: string;
  environment: string;
  statement: string;
  /** Planner estimate shown on the approval card (never EXPLAIN ANALYZE). */
  estimate?: { totalCost: number | null; planRows: number | null };
  /** Set when the user ran the dry run from the card before deciding. */
  dryRun?: boolean;
  /** Set when the user edited the SQL before approving; `statement` holds what actually ran. */
  edited?: boolean;
}

export interface AgentAuditInput {
  actor: AgentActor;
  tool: string;
  decision: AgentDecision;
  reason?: string;
  classification: AgentAuditEntry['classification'];
  connection?: string;
  database?: string;
  environment?: string;
  statement: string;
  estimate?: AgentAuditEntry['estimate'];
  dryRun?: boolean;
  edited?: boolean;
}

export function buildAgentAuditEntry(input: AgentAuditInput, now: Date = new Date()): AgentAuditEntry {
  const reason = input.reason?.trim();
  return {
    at: now.toISOString(),
    source: 'agent',
    actor: input.actor,
    tool: input.tool,
    decision: input.decision,
    ...(reason ? { reason: reason.slice(0, 1000) } : {}),
    classification: input.classification,
    connection: input.connection ?? '',
    database: input.database ?? '',
    environment: input.environment ?? '',
    statement: input.statement.trim().slice(0, MAX_STATEMENT_CHARS),
    ...(input.estimate ? { estimate: input.estimate } : {}),
    ...(input.dryRun ? { dryRun: true } : {}),
    ...(input.edited ? { edited: true } : {}),
  };
}

/** Any line of the audit file: notebook entries predate `source`, so a missing one means notebook. */
export type AnyAuditEntry = (AuditEntry & { source?: 'notebook' }) | AgentAuditEntry;

/** Parse JSONL, skipping blank or corrupt lines (a half-written line must not break export). */
export function parseAuditLog(text: string): AnyAuditEntry[] {
  const out: AnyAuditEntry[] = [];
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) { continue; }
    try {
      const parsed = JSON.parse(trimmed);
      if (parsed && typeof parsed === 'object' && typeof parsed.at === 'string') {
        out.push(parsed as AnyAuditEntry);
      }
    } catch {
      // skip corrupt line
    }
  }
  return out;
}

export interface AuditExportFilter {
  /** Inclusive ISO date/time lower bound. */
  since?: string;
  until?: string;
  source?: 'agent' | 'notebook';
}

export function filterAuditEntries(entries: AnyAuditEntry[], filter: AuditExportFilter = {}): AnyAuditEntry[] {
  return entries.filter((e) => {
    if (filter.since && e.at < filter.since) { return false; }
    if (filter.until && e.at > filter.until) { return false; }
    if (filter.source) {
      const src = e.source === 'agent' ? 'agent' : 'notebook';
      if (src !== filter.source) { return false; }
    }
    return true;
  });
}

export const AUDIT_CSV_COLUMNS = [
  'at',
  'source',
  'actor',
  'tool',
  'decision',
  'reason',
  'kind',
  'classification',
  'verb',
  'environment',
  'connection',
  'host',
  'database',
  'estimate_total_cost',
  'estimate_plan_rows',
  'dry_run',
  'edited',
  'statement',
] as const;

/**
 * RFC 4180 quoting, plus a leading `'` on cells that start with `= + - @ TAB CR` so a
 * spreadsheet never evaluates SQL text or a typed deny reason as a formula.
 */
export function csvCell(value: unknown): string {
  if (value === undefined || value === null) { return ''; }
  let s = String(value);
  if (/^[=+\-@\t\r]/.test(s)) { s = `'${s}`; }
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function auditEntriesToCsv(entries: AnyAuditEntry[]): string {
  const rows = entries.map((e) => {
    const agent = e.source === 'agent' ? (e as AgentAuditEntry) : undefined;
    const nb = agent ? undefined : (e as AuditEntry);
    return [
      e.at,
      agent ? 'agent' : 'notebook',
      agent?.actor,
      agent?.tool,
      agent?.decision,
      agent?.reason,
      nb?.kind,
      agent?.classification,
      nb?.verb,
      e.environment,
      e.connection,
      nb?.host,
      e.database,
      agent?.estimate?.totalCost,
      agent?.estimate?.planRows,
      agent?.dryRun ? 'true' : '',
      agent?.edited ? 'true' : '',
      e.statement,
    ].map(csvCell).join(',');
  });
  return [AUDIT_CSV_COLUMNS.join(','), ...rows].join('\r\n') + '\r\n';
}
