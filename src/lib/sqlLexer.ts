/**
 * Splits PostgreSQL text into code, comments and quoted parts, following the server's own lexer
 * (`src/backend/parser/scan.l`). Everything that asks "is this position inside a string?" uses this
 * file, so that the statement splitter, the statement finder and the safety checks always agree.
 *
 * No `vscode` import: usable from the renderer, tests and scripts.
 */

export type SqlSegmentKind =
  /** Everything that is not one of the kinds below. */
  | 'code'
  | 'line-comment'
  | 'block-comment'
  /** `'...'`, `E'...'` (the prefix letter itself is reported as code). */
  | 'string'
  /** `$$...$$`, `$tag$...$tag$` including both tags. */
  | 'dollar'
  /** `"..."` */
  | 'identifier';

export interface SqlSegment {
  kind: SqlSegmentKind;
  start: number;
  /** Exclusive. */
  end: number;
  /** False when the text ends before the closing quote or comment end. */
  closed: boolean;
}

const IDENT_START = /[A-Za-z_\u0080-\uffff]/;
const IDENT_PART = /[A-Za-z0-9_$\u0080-\uffff]/;
const DOLLAR_TAG = /\$(?:[A-Za-z_\u0080-\uffff][A-Za-z0-9_\u0080-\uffff]*)?\$/y;
/** A string goes on after whitespace that contains a line break, keeping its escape mode. */
const STRING_CONTINUES = /[ \t\f\v]*[\n\r](?:[ \t\f\v\n\r]|--[^\n\r]*[\n\r])*'/y;

function matchAt(re: RegExp, sql: string, index: number): string | undefined {
  re.lastIndex = index;
  return re.exec(sql)?.[0];
}

/** End of a quoted part that starts at `open`; a doubled quote stays inside. */
function endOfQuoted(sql: string, open: number, quote: string, backslash: boolean): { end: number; closed: boolean } {
  let i = open + 1;
  while (i < sql.length) {
    if (backslash && sql[i] === '\\') {
      i += 2;
      continue;
    }
    if (sql[i] === quote) {
      if (sql[i + 1] === quote) {
        i += 2;
        continue;
      }
      if (quote === "'") {
        const more = matchAt(STRING_CONTINUES, sql, i + 1);
        if (more) {
          i += 1 + more.length;
          continue;
        }
      }
      return { end: i + 1, closed: true };
    }
    i++;
  }
  return { end: sql.length, closed: false };
}

function endOfBlockComment(sql: string, open: number): { end: number; closed: boolean } {
  let depth = 1;
  let i = open + 2;
  while (i < sql.length) {
    if (sql[i] === '/' && sql[i + 1] === '*') {
      depth++;
      i += 2;
    } else if (sql[i] === '*' && sql[i + 1] === '/') {
      depth--;
      i += 2;
      if (depth === 0) {
        return { end: i, closed: true };
      }
    } else {
      i++;
    }
  }
  return { end: sql.length, closed: false };
}

/** All segments in order, without gaps. */
export function lexSql(sql: string): SqlSegment[] {
  const segments: SqlSegment[] = [];
  let codeStart = 0;
  let i = 0;

  const push = (kind: SqlSegmentKind, start: number, end: number, closed: boolean): void => {
    if (start > codeStart) {
      segments.push({ kind: 'code', start: codeStart, end: start, closed: true });
    }
    segments.push({ kind, start, end, closed });
    codeStart = end;
    i = end;
  };

  while (i < sql.length) {
    const ch = sql[i];

    if (IDENT_START.test(ch)) {
      const start = i;
      while (i < sql.length && IDENT_PART.test(sql[i])) {
        i++;
      }
      // E'..' is the only string form in which a backslash escapes.
      if (i - start === 1 && (ch === 'e' || ch === 'E') && sql[i] === "'") {
        const { end, closed } = endOfQuoted(sql, i, "'", true);
        push('string', i, end, closed);
      }
      continue;
    }

    if (ch === '-' && sql[i + 1] === '-') {
      let end = i + 2;
      while (end < sql.length && sql[end] !== '\n' && sql[end] !== '\r') {
        end++;
      }
      push('line-comment', i, end, true);
      continue;
    }

    if (ch === '/' && sql[i + 1] === '*') {
      const { end, closed } = endOfBlockComment(sql, i);
      push('block-comment', i, end, closed);
      continue;
    }

    if (ch === "'") {
      const { end, closed } = endOfQuoted(sql, i, "'", false);
      push('string', i, end, closed);
      continue;
    }

    if (ch === '"') {
      const { end, closed } = endOfQuoted(sql, i, '"', false);
      push('identifier', i, end, closed);
      continue;
    }

    if (ch === '$') {
      const tag = matchAt(DOLLAR_TAG, sql, i);
      if (tag) {
        const close = sql.indexOf(tag, i + tag.length);
        push('dollar', i, close === -1 ? sql.length : close + tag.length, close !== -1);
        continue;
      }
    }

    i++;
  }

  if (codeStart < sql.length) {
    segments.push({ kind: 'code', start: codeStart, end: sql.length, closed: true });
  }
  return segments;
}

/** Same length as the input: every character outside `keep` becomes a space. */
export function maskSql(sql: string, keep: ReadonlySet<SqlSegmentKind>): string {
  let out = '';
  for (const s of lexSql(sql)) {
    out += keep.has(s.kind) ? sql.slice(s.start, s.end) : ' '.repeat(s.end - s.start);
  }
  return out;
}

const CODE_ONLY: ReadonlySet<SqlSegmentKind> = new Set(['code']);

export interface SqlRange {
  start: number;
  /** Exclusive; includes the `;`. */
  end: number;
}

/**
 * Statement ranges, without gaps. A `;` does not end a statement inside a `BEGIN ATOMIC ... END`
 * function body or inside the parentheses of `CREATE RULE ... DO (...)`.
 */
export function statementRanges(sql: string): SqlRange[] {
  const code = maskSql(sql, CODE_ONLY);
  const ranges: SqlRange[] = [];
  const token = /[A-Za-z_\u0080-\uffff][A-Za-z0-9_$\u0080-\uffff]*|[;()]/g;

  let start = 0;
  let words: string[] = [];
  let routine = false;
  let rule = false;
  let atomicDepth = 0;
  let parens = 0;
  let previous = '';

  const reset = (): void => {
    words = [];
    routine = false;
    rule = false;
    atomicDepth = 0;
    parens = 0;
    previous = '';
  };

  let match: RegExpExecArray | null;
  while ((match = token.exec(code)) !== null) {
    const text = match[0];
    if (text === '(') {
      parens++;
      previous = text;
      continue;
    }
    if (text === ')') {
      parens = Math.max(0, parens - 1);
      previous = text;
      continue;
    }
    if (text === ';') {
      if (atomicDepth > 0 || (rule && parens > 0)) {
        previous = text;
        continue;
      }
      ranges.push({ start, end: match.index + 1 });
      start = match.index + 1;
      reset();
      continue;
    }

    const word = text.toUpperCase();
    if (words.length < 4) {
      words.push(word);
      const head = words.join(' ');
      routine ||= /^CREATE (OR REPLACE )?(FUNCTION|PROCEDURE)$/.test(head);
      rule ||= /^CREATE (OR REPLACE )?RULE$/.test(head);
    }
    if (routine) {
      if (word === 'ATOMIC' && previous === 'BEGIN' && atomicDepth === 0) {
        atomicDepth = 1;
      } else if (atomicDepth > 0 && word === 'CASE') {
        atomicDepth++;
      } else if (atomicDepth > 0 && word === 'END') {
        atomicDepth--;
      }
    }
    previous = word;
  }

  if (start < sql.length) {
    ranges.push({ start, end: sql.length });
  }
  return ranges;
}
