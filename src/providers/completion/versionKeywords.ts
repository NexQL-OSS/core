/** Completions for syntax that only some server versions accept. */
import { PG_VERSION_18, PG_VERSION_19 } from '../../lib/postgresServerVersion';
import { maskSql, SqlSegmentKind } from '../../lib/sqlLexer';

const CODE: ReadonlySet<SqlSegmentKind> = new Set(['code']);

export interface VersionKeyword {
  label: string;
  snippet: string;
  detail: string;
}

const kw = (label: string, snippet: string, detail: string): VersionKeyword => ({ label, snippet, detail });

/**
 * Keywords that fit the text before the cursor. An unknown server version (0)
 * gets none of the version-specific ones.
 */
export function versionKeywords(textBeforeCursor: string, serverVersionNum: number): VersionKeyword[] {
  const code = maskSql(textBeforeCursor, CODE);
  const statement = code.slice(code.lastIndexOf(';') + 1);
  const pg18 = serverVersionNum >= PG_VERSION_18;
  const pg19 = serverVersionNum >= PG_VERSION_19;
  const out: VersionKeyword[] = [];

  if (pg19 && /^\s*\w*$/.test(statement)) {
    out.push(
      kw('REPACK', 'REPACK ${1:table};', 'Rewrite a table (PG19+, locks it)'),
      kw('REPACK (CONCURRENTLY)', 'REPACK (CONCURRENTLY) ${1:table};', 'Rewrite a table online (PG19+)'),
    );
  }
  if (pg19 && /^\s*EXPLAIN\s*\([^)]*$/i.test(statement)) {
    out.push(kw('IO', 'IO', 'EXPLAIN ANALYZE option (PG19+)'));
  }
  if (/\bON\s+CONFLICT\s*(\([^;]*\)|ON\s+CONSTRAINT\s+\S+)\s+(WHERE\s[^;]*?\s)?\w*$/i.test(statement)) {
    out.push(
      kw('DO NOTHING', 'DO NOTHING', 'Skip the conflicting row'),
      kw('DO UPDATE SET', 'DO UPDATE SET ${1:column} = EXCLUDED.${1:column}', 'Update the existing row'),
    );
    if (pg19) {
      out.push(kw('DO SELECT', 'DO SELECT RETURNING ${1:*}', 'Return the existing row (PG19+)'));
    }
  }
  if (pg18 && /^\s*(INSERT|UPDATE|DELETE|MERGE|WITH)\b[\s\S]*\bRETURNING\b[^)]*$/i.test(statement)) {
    out.push(kw('old.*', 'old.*', 'Row before the change (PG18+)'), kw('new.*', 'new.*', 'Row after the change (PG18+)'));
  }
  if (pg19 && /\b(FIRST_VALUE|LAST_VALUE|NTH_VALUE|LAG|LEAD)\s*\((?:[^()]|\([^()]*\))*\)\s+\w*$/i.test(statement)) {
    out.push(
      kw('IGNORE NULLS', 'IGNORE NULLS OVER (${1})', 'Window function skips nulls (PG19+)'),
      kw('RESPECT NULLS', 'RESPECT NULLS OVER (${1})', 'Window function keeps nulls (PG19+)'),
    );
  }
  if (pg18 && /^\s*(CREATE|ALTER)\b[\s\S]*\bTABLE\b[\s\S]*[(,]|\bADD\s+COLUMN\b/i.test(statement)) {
    out.push(kw('GENERATED ALWAYS AS (...) VIRTUAL', 'GENERATED ALWAYS AS (${1:expression}) VIRTUAL', 'Computed on read (PG18+)'));
  }
  return out;
}
