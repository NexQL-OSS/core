import { lexSql } from '../../lib/sqlLexer';
import { SqlParser } from '../../providers/kernel/SqlParser';

/** Pure text questions about a `.sql` file. No `vscode` import. */

export interface RunnableSql {
  text: string;
  /** Where `text` starts in the file. */
  start: number;
}

function trimmedRange(source: string, start: number, end: number): RunnableSql | undefined {
  const raw = source.slice(start, end);
  const text = raw.trim();
  return text ? { text, start: start + raw.length - raw.trimStart().length } : undefined;
}

/** True when the text is only comments, spaces and semicolons. */
function isBlank(text: string): boolean {
  return lexSql(text).every(
    (s) => s.kind === 'line-comment' || s.kind === 'block-comment' || (s.kind === 'code' && /^[\s;]*$/.test(text.slice(s.start, s.end))),
  );
}

/** Every statement of the file, without parts that hold only comments. */
export function fileStatements(source: string): RunnableSql[] {
  return SqlParser.splitSqlStatementRanges(source)
    .filter((r) => !isBlank(r.text))
    .map((r) => trimmedRange(source, r.start, r.end)!);
}

/**
 * The statement at the cursor. Behind the `;` on the same line, that is the statement that just ended.
 * On empty lines between two statements it is the one before, and before the first one the first.
 */
export function statementAt(source: string, offset: number): RunnableSql | undefined {
  const statements = fileStatements(source);
  let previous: RunnableSql | undefined;
  for (const s of statements) {
    if (offset < s.start) {
      const between = source.slice(previous ? previous.start + previous.text.length : 0, s.start);
      const cursor = offset - (s.start - between.length);
      // Same line as the next statement, and not the line where the previous one ends.
      const nextLine = between.lastIndexOf('\n') + 1;
      return previous && !(nextLine > 0 && cursor >= nextLine) ? previous : s;
    }
    if (offset <= s.start + s.text.length) {
      const atEnd = offset === s.start + s.text.length;
      const next = atEnd ? statements.find((n) => n.start === offset) : undefined;
      return next && !s.text.endsWith(';') ? next : s;
    }
    previous = s;
  }
  return previous;
}

/** The selection if there is one, else the statement at the cursor. */
export function runnableSql(source: string, selectionStart: number, selectionEnd: number): RunnableSql | undefined {
  if (selectionStart !== selectionEnd) {
    const selected = trimmedRange(source, selectionStart, selectionEnd);
    if (selected) {
      return isBlank(selected.text) ? undefined : selected;
    }
  }
  return statementAt(source, selectionStart);
}

/**
 * The first psql command (`\d`, `\copy`, `\gexec`) in the text, with its offset. SQL itself never has a
 * backslash outside quotes and comments, so sending such a file would only give a syntax error.
 */
export function findPsqlCommand(sql: string): { command: string; offset: number } | undefined {
  for (const s of lexSql(sql)) {
    if (s.kind !== 'code') {
      continue;
    }
    const at = sql.slice(s.start, s.end).indexOf('\\');
    if (at >= 0) {
      const offset = s.start + at;
      return { command: /^\\\S*/.exec(sql.slice(offset))![0], offset };
    }
  }
  return undefined;
}

/** Where a run started in the file now, if the text that ran is still in it. */
export function locateRun(source: string, run: RunnableSql): number | undefined {
  if (source.startsWith(run.text, run.start)) {
    return run.start;
  }
  const first = source.indexOf(run.text);
  return first >= 0 && source.indexOf(run.text, first + 1) < 0 ? first : undefined;
}
