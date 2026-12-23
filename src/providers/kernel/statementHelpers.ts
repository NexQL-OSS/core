import * as vscode from 'vscode';
import { maskSql, type SqlSegmentKind } from '../../lib/sqlLexer';

/** Helpers shared by the notebook executor and `executeQueryImpl`. */

const CODE_ONLY: ReadonlySet<SqlSegmentKind> = new Set(['code']);
const WITHOUT_COMMENTS: ReadonlySet<SqlSegmentKind> = new Set(['code', 'string', 'dollar', 'identifier']);

/** Same length as the input, with comments, quoted parts and everything in parentheses blanked. */
function topLevelCode(sql: string): string {
  let depth = 0;
  let out = '';
  for (const ch of maskSql(sql, CODE_ONLY)) {
    if (ch === ')') {
      depth = Math.max(0, depth - 1);
    }
    out += depth === 0 ? ch : ' ';
    if (ch === '(') {
      depth++;
    }
  }
  return out;
}

/**
 * Appends `LIMIT n` to a plain SELECT. Left alone: statements that already limit their rows
 * (`LIMIT`, `FETCH FIRST`), and `SELECT ... INTO`, where a limit would silently create a table with
 * only some of the rows.
 */
export function appendLimit(query: string, limit: number): string {
  const code = topLevelCode(query);
  if (!/^\s*SELECT\b/i.test(code) || /\b(LIMIT|FETCH|INTO)\b/i.test(code)) {
    return query;
  }
  const end = maskSql(query, WITHOUT_COMMENTS).trimEnd().replace(/;$/, '').trimEnd().length;
  return `${query.slice(0, end)} LIMIT ${limit}${query.slice(end)}`.trim();
}

/** The row limit from the profile, the notebook or the settings, in this order. */
export function resolveRowLimit(connection: any, notebookMetadata?: any, profileContext?: any): number | null {
  if (profileContext?.autoLimitSelectResults > 0) {
    return profileContext.autoLimitSelectResults;
  }
  if (notebookMetadata?.autoLimitSelectResults > 0) {
    return notebookMetadata.autoLimitSelectResults;
  }
  const config = vscode.workspace.getConfiguration();
  return config.get<boolean>('postgresExplorer.query.autoLimitEnabled', true) || connection.readOnlyMode
    ? config.get<number>('postgresExplorer.performance.defaultLimit', 1000)
    : null;
}

export function applyAutoLimit(query: string, connection: any, notebookMetadata?: any, profileContext?: any): string {
  const limit = resolveRowLimit(connection, notebookMetadata, profileContext);
  return limit ? appendLimit(query, limit) : query;
}

/**
 * Guesses the table of a simple query and reads its primary key.
 * Uses `to_regclass`, which returns null for an unknown name: a failing cast here would abort the
 * transaction the user has open.
 */
export async function getTableInfo(
  client: { query: (sql: string, values: unknown[]) => Promise<{ rows: any[] }> },
  query: string,
): Promise<{ schema: string; table: string; primaryKeys: string[] } | undefined> {
  const fromMatch = query.match(/FROM\s+["']?([a-zA-Z0-9_.]+)["']?/i);
  if (!fromMatch) {
    return undefined;
  }
  const parts = fromMatch[1].split('.');
  const table = parts.length > 1 ? parts[1] : parts[0];
  const schema = parts.length > 1 ? parts[0] : 'public';
  if (!/^[a-zA-Z_]\w*$/.test(schema) || !/^[a-zA-Z_]\w*$/.test(table)) {
    return undefined;
  }
  try {
    const { rows } = await client.query(
      `SELECT to_regclass($1) IS NOT NULL AS found,
              ARRAY(SELECT a.attname::text
                    FROM pg_index i
                    JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY(i.indkey)
                    WHERE i.indrelid = to_regclass($1) AND i.indisprimary) AS keys`,
      [`${schema}.${table}`],
    );
    return rows[0]?.found ? { schema, table, primaryKeys: rows[0].keys } : undefined;
  } catch {
    return undefined;
  }
}
