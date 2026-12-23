/**
 * What the name at a position of a SQL text refers to: a relation, column or function of the catalog,
 * or a CTE or alias of the statement itself. A heuristic reader, not a parser: when it cannot tell,
 * it answers nothing.
 *
 * No `vscode` import: usable from tests and scripts.
 */
import { lexSql, statementRanges } from '../../lib/sqlLexer';
import { PG_RESERVED_WORDS } from '../../providers/sql-completion-shared';

export interface CatalogLookup {
  searchPath: readonly string[];
  hasRelation(schema: string, name: string): boolean;
  hasColumn(schema: string, relation: string, column: string): boolean;
  hasFunction(schema: string, name: string): boolean;
}

export interface Span {
  start: number;
  /** Exclusive. */
  end: number;
}

export type Target =
  | { kind: 'relation'; schema: string; name: string }
  | { kind: 'column'; schema: string; table: string; column: string }
  | { kind: 'function'; schema: string; name: string }
  | { kind: 'cte'; name: string; columns: string[]; definition: Span }
  | { kind: 'alias'; name: string; definition: Span; of: Target | 'subquery' | 'function' };

export interface Resolution {
  target: Target;
  /** The name under the cursor. */
  span: Span;
}

interface Token extends Span {
  kind: 'word' | 'quoted' | 'literal' | 'punct';
  /** As PostgreSQL reads it: unquoted words folded to lower case, quotes removed. */
  value: string;
}

interface Scope {
  parent?: Scope;
  items: Item[];
}

interface Item {
  kind: 'relation' | 'subquery' | 'function';
  /** Token indexes of the name, `[schema, name]` or `[name]`. */
  name: number[];
  alias?: number;
  /** The table that INSERT or UPDATE writes. */
  isTarget?: boolean;
}

interface Cte {
  token: number;
  columns: string[];
  /** Token range in which the name means this CTE. */
  from: number;
  to: number;
}

interface Statement {
  tokens: Token[];
  scopeOf: Scope[];
  items: Item[];
  ctes: Cte[];
  /** Tokens that name a column of an alias or CTE column list. */
  columnDefinitions: Set<number>;
}

const QUERY_STARTS = new Set(['select', 'with', 'values', 'insert', 'update', 'delete', 'merge']);
const SET_OPERATORS = new Set(['union', 'intersect', 'except']);
const ENDS_FROM = new Set(['where', 'group', 'order', 'having', 'window', 'limit', 'offset', 'fetch', 'returning', 'set', 'values', 'select', 'when', 'for']);
/** Words that may follow a relation and are not its alias. */
const NOT_AN_ALIAS = new Set([...PG_RESERVED_WORDS, 'left', 'right', 'full', 'inner', 'cross', 'natural', 'join', 'set', 'values', 'when', 'tablesample', 'overriding', 'add', 'drop', 'alter', 'rename', 'enable', 'disable', 'attach', 'detach', 'owner', 'validate', 'inherit', 'cluster', 'reset', 'replica', 'cascade', 'restart', 'continue', 'restrict']);
/** Words after which a name is not an implicit output alias. */
const BEFORE_COLUMN = new Set([...PG_RESERVED_WORDS, 'by', 'set', 'between', 'filter', 'over', 'partition', 'of', 'to', 'column', 'index', 'key', 'recursive', 'materialized', 'escape', 'at', 'zone', 'within', 'nulls', 'cube', 'rollup', 'sets', 'update', 'delete', 'insert', 'values', 'returning', 'analyze', 'explain', 'describe', 'vacuum', 'truncate', 'sequence', 'view', 'if', 'exists']);
/** Words after which a bare name is a relation even outside FROM. */
const BEFORE_RELATION = new Set(['table', 'view', 'truncate', 'on', 'only', 'references', 'analyze', 'vacuum', 'describe', 'sequence', 'exists', 'copy', 'inherits']);

/** PostgreSQL folds ASCII only in a multi-byte database. */
function fold(word: string): string {
  return word.replace(/[A-Z]+/g, (upper) => upper.toLowerCase());
}

function tokenize(sql: string): Token[] {
  const tokens: Token[] = [];
  const pattern = /[A-Za-z_\u0080-\uffff][A-Za-z0-9_$\u0080-\uffff]*|\$\d+|\d[\w.]*|::|\S/g;
  for (const segment of lexSql(sql)) {
    const text = sql.slice(segment.start, segment.end);
    if (segment.kind === 'code') {
      for (const match of text.matchAll(pattern)) {
        const word = match[0];
        const start = segment.start + match.index;
        const kind = /^[A-Za-z_\u0080-\uffff]/.test(word) ? 'word' : /^[$\d]./.test(word) || /^\d/.test(word) ? 'literal' : 'punct';
        tokens.push({ kind, value: kind === 'word' ? fold(word) : word, start, end: start + word.length });
      }
    } else if (segment.kind === 'identifier') {
      tokens.push({ kind: 'quoted', value: text.slice(1, segment.closed ? -1 : undefined).replace(/""/g, '"'), start: segment.start, end: segment.end });
    } else if (segment.kind === 'string' || segment.kind === 'dollar') {
      // The prefix of E'..', N'..', B'..' and X'..' is part of the literal.
      const last = tokens[tokens.length - 1];
      if (last?.kind === 'word' && last.end === segment.start && /^[enbx]$/.test(last.value)) {
        tokens.pop();
      }
      tokens.push({ kind: 'literal', value: '', start: segment.start, end: segment.end });
    }
  }
  return tokens;
}

function isName(token: Token | undefined): boolean {
  return token?.kind === 'word' || token?.kind === 'quoted';
}

function isPunct(token: Token | undefined, value: string): boolean {
  return token?.kind === 'punct' && token.value === value;
}

/** The unquoted word at `i`, or an empty string. */
function word(tokens: Token[], i: number): string {
  return tokens[i]?.kind === 'word' ? tokens[i].value : '';
}

function read(tokens: Token[]): Statement {
  const statement: Statement = { tokens, scopeOf: [], items: [], ctes: [], columnDefinitions: new Set() };
  const closing = new Map<number, number>();
  const open: number[] = [];
  tokens.forEach((t, i) => {
    if (isPunct(t, '(')) {
      open.push(i);
    } else if (isPunct(t, ')') && open.length) {
      closing.set(open.pop()!, i);
    }
  });
  const close = (i: number): number => closing.get(i) ?? tokens.length;
  const startsQuery = (i: number): boolean => QUERY_STARTS.has(word(tokens, i + 1));
  const isIndex = tokens.some((t) => t.kind === 'word' && t.value === 'index');

  /** Reads `(a, b)` at `i` and returns the index after it. */
  function columnList(i: number, scope: Scope, into: string[] = []): number {
    const end = close(i);
    for (let j = i; j <= end && j < tokens.length; j++) {
      statement.scopeOf[j] = scope;
      if (j > i && isName(tokens[j]) && (isPunct(tokens[j - 1], '(') || isPunct(tokens[j - 1], ','))) {
        statement.columnDefinitions.add(j);
        into.push(tokens[j].value);
      }
    }
    return end + 1;
  }

  /** A CTE list after `with`; returns the index to continue at. */
  function ctes(i: number, groupEnd: number, scope: Scope): number {
    const recursive = word(tokens, i) === 'recursive';
    let j = recursive ? i + 1 : i;
    statement.scopeOf[i] = scope;
    const listStart = j;
    while (isName(tokens[j])) {
      const token = j;
      const columns: string[] = [];
      let k = j + 1;
      if (isPunct(tokens[k], '(')) {
        k = close(k) + 1;
      }
      if (word(tokens, k) !== 'as') {
        break;
      }
      k++;
      while (word(tokens, k) === 'not' || word(tokens, k) === 'materialized') {
        k++;
      }
      if (!isPunct(tokens[k], '(')) {
        break;
      }
      const end = close(k);
      for (let n = i; n < k; n++) {
        statement.scopeOf[n] = scope;
      }
      if (isPunct(tokens[token + 1], '(')) {
        columnList(token + 1, scope, columns);
      }
      statement.ctes.push({ token, columns, from: recursive ? listStart : end + 1, to: groupEnd });
      walk(k + 1, end, { parent: scope, items: [] }, true);
      statement.scopeOf[k] = scope;
      statement.scopeOf[end] = scope;
      j = end + 1;
      if (!isPunct(tokens[j], ',')) {
        break;
      }
      statement.scopeOf[j] = scope;
      j++;
    }
    return j;
  }

  /** One entry of a FROM list, or a written table, at `i`; returns the index after it. */
  function item(i: number, scope: Scope, options: { asOnly?: boolean; isTarget?: boolean } = {}): number {
    let j = i;
    while (['only', 'lateral', 'if', 'exists'].includes(word(tokens, j))) {
      statement.scopeOf[j++] = scope;
    }
    let entry: Item;
    if (isPunct(tokens[j], '(')) {
      const end = close(j);
      statement.scopeOf[j] = scope;
      statement.scopeOf[end] = scope;
      if (startsQuery(j)) {
        walk(j + 1, end, { parent: scope, items: [] }, true);
        entry = { kind: 'subquery', name: [] };
      } else {
        walk(j + 1, end, scope, true, true);
        entry = { kind: 'subquery', name: [] };
      }
      j = end + 1;
    } else if (isName(tokens[j]) && !(tokens[j].kind === 'word' && PG_RESERVED_WORDS.has(tokens[j].value))) {
      const name = [j];
      statement.scopeOf[j] = scope;
      while (isPunct(tokens[j + 1], '.') && isName(tokens[j + 2])) {
        statement.scopeOf[j + 1] = scope;
        statement.scopeOf[j + 2] = scope;
        j += 2;
        name.push(j);
      }
      j++;
      // `insert into t (a)` and `on t (a)` list columns; anywhere else `name(` calls a function.
      entry = { kind: isPunct(tokens[j], '(') && !options.asOnly ? 'function' : 'relation', name, isTarget: options.isTarget };
      if (entry.kind === 'function') {
        const end = close(j);
        statement.scopeOf[j] = scope;
        statement.scopeOf[end] = scope;
        walk(j + 1, end, scope, false);
        j = end + 1;
      }
    } else {
      return j;
    }

    const hasAs = word(tokens, j) === 'as';
    if (hasAs) {
      statement.scopeOf[j++] = scope;
    }
    const next = tokens[j];
    if (isName(next) && (hasAs || (!options.asOnly && !(next.kind === 'word' && NOT_AN_ALIAS.has(next.value))))) {
      entry.alias = j;
      statement.scopeOf[j++] = scope;
      if (isPunct(tokens[j], '(') && !options.asOnly) {
        j = columnList(j, scope);
      }
    }
    scope.items.push(entry);
    statement.items.push(entry);
    return j;
  }

  /** Tokens `[from, to)` of one parenthesised group, or of the whole statement. */
  function walk(from: number, to: number, start: Scope, isQuery: boolean, isJoinGroup = false): void {
    let scope = start;
    let inFrom = false;
    let verb = '';
    let i = from;
    if (isJoinGroup) {
      inFrom = true;
      i = item(i, scope);
    }
    while (i < to && i < tokens.length) {
      statement.scopeOf[i] = scope;
      const t = tokens[i];
      if (isPunct(t, '(')) {
        const end = close(i);
        if (startsQuery(i)) {
          walk(i + 1, end, { parent: scope, items: [] }, true);
        } else {
          walk(i + 1, end, scope, false);
        }
        statement.scopeOf[end] = scope;
        i = end + 1;
        continue;
      }
      if (!isQuery) {
        i++;
        continue;
      }
      if (inFrom && isPunct(t, ',')) {
        i = item(i + 1, scope);
        continue;
      }
      const w = word(tokens, i);
      const previous = word(tokens, i - 1);
      if (!verb && w !== 'with' && (QUERY_STARTS.has(w) || w === 'create' || w === 'alter' || w === 'copy')) {
        verb = w;
      }
      if (w === 'with') {
        const next = ctes(i + 1, to, scope);
        i = Math.max(next, i + 1);
        continue;
      }
      if (SET_OPERATORS.has(w)) {
        scope = { parent: start.parent, items: [] };
        inFrom = false;
        verb = '';
      } else if (ENDS_FROM.has(w)) {
        inFrom = false;
      }

      if (w === 'from' && previous !== 'distinct') {
        inFrom = true;
        i = item(i + 1, scope);
      } else if (w === 'join') {
        i = item(i + 1, scope);
      } else if (w === 'into') {
        i = item(i + 1, scope, { asOnly: previous === 'insert', isTarget: true });
      } else if (w === 'update' && !['for', 'do', 'on', 'key', 'before', 'after', 'or', 'of', 'then'].includes(previous) && word(tokens, i + 1) !== 'set') {
        i = item(i + 1, scope, { isTarget: true });
      } else if (w === 'using' && (verb === 'delete' || verb === 'merge') && (!isPunct(tokens[i + 1], '(') || startsQuery(i + 1))) {
        inFrom = true;
        i = item(i + 1, scope);
      } else if ((w === 'table' && (previous === 'alter' || previous === 'truncate')) || (w === 'truncate' && word(tokens, i + 1) !== 'table')) {
        i = item(i + 1, scope);
      } else if (w === 'on' && verb === 'create' && isIndex) {
        i = item(i + 1, scope, { asOnly: true });
      } else {
        i++;
      }
    }
  }

  walk(0, tokens.length, { items: [] }, true);
  return statement;
}

function span(token: Token): Span {
  return { start: token.start, end: token.end };
}

/** The first schema of the search path that has it, or the named one. */
function findSchema(catalog: CatalogLookup, has: (schema: string) => boolean, schema?: string): string | undefined {
  if (schema !== undefined) {
    return has(schema) ? schema : undefined;
  }
  return catalog.searchPath.find(has);
}

function findRelation(catalog: CatalogLookup, name: string, schema?: string): Target | undefined {
  const found = findSchema(catalog, (s) => catalog.hasRelation(s, name), schema);
  return found === undefined ? undefined : { kind: 'relation', schema: found, name };
}

function findFunction(catalog: CatalogLookup, name: string, schema?: string): Target | undefined {
  const found = findSchema(catalog, (s) => catalog.hasFunction(s, name), schema);
  return found === undefined ? undefined : { kind: 'function', schema: found, name };
}

function visibleCte(statement: Statement, name: string, at: number): Cte | undefined {
  // The innermost one wins.
  return [...statement.ctes]
    .filter((c) => statement.tokens[c.token].value === name && at >= c.from && at <= c.to)
    .sort((a, b) => b.from - a.from)[0];
}

function cteTarget(statement: Statement, cte: Cte): Target {
  const token = statement.tokens[cte.token];
  return { kind: 'cte', name: token.value, columns: cte.columns, definition: span(token) };
}

/** What a FROM entry reads: a CTE, or a table or view of the catalog. */
function itemSource(statement: Statement, catalog: CatalogLookup, entry: Item): Target | undefined {
  const names = entry.name.map((i) => statement.tokens[i].value);
  if (entry.kind === 'function') {
    return findFunction(catalog, names[names.length - 1], names.length > 1 ? names[names.length - 2] : undefined);
  }
  if (entry.kind !== 'relation') {
    return undefined;
  }
  if (names.length === 1) {
    const cte = visibleCte(statement, names[0], entry.name[0]);
    if (cte) {
      return cteTarget(statement, cte);
    }
  }
  return findRelation(catalog, names[names.length - 1], names.length > 1 ? names[names.length - 2] : undefined);
}

function aliasTarget(statement: Statement, catalog: CatalogLookup, entry: Item): Target {
  const token = statement.tokens[entry.alias!];
  const of = entry.kind === 'relation' ? itemSource(statement, catalog, entry) : undefined;
  return { kind: 'alias', name: token.value, definition: span(token), of: of ?? (entry.kind === 'function' ? 'function' : 'subquery') };
}

/** The FROM entry that the qualifier `name` means at token `at`, innermost scope first. */
function entryNamed(statement: Statement, name: string, at: number): Item | undefined {
  for (let scope: Scope | undefined = statement.scopeOf[at]; scope; scope = scope.parent) {
    const found = scope.items.find((entry) => {
      const label = entry.alias ?? entry.name[entry.name.length - 1];
      return label !== undefined && statement.tokens[label].value === name;
    });
    if (found) {
      return found;
    }
  }
  // `excluded` in ON CONFLICT stands for the inserted row.
  return name === 'excluded' ? statement.items.find((entry) => entry.isTarget) : undefined;
}

function columnOf(statement: Statement, catalog: CatalogLookup, entry: Item, column: string): Target | undefined {
  const source = itemSource(statement, catalog, entry);
  return source?.kind === 'relation' && catalog.hasColumn(source.schema, source.name, column)
    ? { kind: 'column', schema: source.schema, table: source.name, column }
    : undefined;
}

/** A column named without qualifier: it must belong to exactly one relation of the nearest scope. */
function bareColumn(statement: Statement, catalog: CatalogLookup, column: string, at: number): Target | undefined {
  for (let scope: Scope | undefined = statement.scopeOf[at]; scope; scope = scope.parent) {
    const found = scope.items.map((entry) => columnOf(statement, catalog, entry, column)).filter((t) => t !== undefined);
    if (found.length) {
      return found.length === 1 ? found[0] : undefined;
    }
    // It may come from a source whose columns are not known; an outer table would be a guess.
    if (scope.items.some((entry) => itemSource(statement, catalog, entry)?.kind !== 'relation')) {
      return undefined;
    }
  }
  return undefined;
}

/** `set a = 1, b = 2` and `insert into t (a, b)` name columns of the written table. */
function writtenColumn(statement: Statement, at: number): Item | undefined {
  const { tokens, scopeOf } = statement;
  const target = scopeOf[at]?.items.find((entry) => entry.isTarget) ?? statement.items.find((entry) => entry.isTarget);
  if (!target) {
    return undefined;
  }
  const last = target.alias ?? target.name[target.name.length - 1];
  if (isPunct(tokens[last + 1], '(')) {
    let j = last + 2;
    while (j < at && (isName(tokens[j]) || isPunct(tokens[j], ','))) {
      j++;
    }
    if (j === at) {
      return target;
    }
  }
  const isSet = word(tokens, at - 1) === 'set' || isPunct(tokens[at - 1], ',');
  return isSet && isPunct(tokens[at + 1], '=') && tokens.slice(0, at).some((t) => t.value === 'set') ? target : undefined;
}

/** Whether `i` closes the parentheses of `distinct on (...)`; a column list follows them. */
function endsDistinctOn(tokens: Token[], i: number): boolean {
  if (!isPunct(tokens[i], ')')) {
    return false;
  }
  let depth = 0;
  for (let j = i; j >= 0; j--) {
    depth += isPunct(tokens[j], ')') ? 1 : isPunct(tokens[j], '(') ? -1 : 0;
    if (depth === 0) {
      return word(tokens, j - 1) === 'on' && word(tokens, j - 2) === 'distinct';
    }
  }
  return false;
}

function target(statement: Statement, catalog: CatalogLookup, at: number): Target | undefined {
  const { tokens } = statement;
  const token = tokens[at];
  const chain = [at];
  while (isPunct(tokens[chain[0] - 1], '.') && isName(tokens[chain[0] - 2])) {
    chain.unshift(chain[0] - 2);
  }
  let last = at;
  while (isPunct(tokens[last + 1], '.') && (isName(tokens[last + 2]) || isPunct(tokens[last + 2], '*'))) {
    last += 2;
  }
  const names = chain.map((i) => tokens[i].value);
  const name = token.value;
  const qualified = chain.length > 1;

  if (statement.columnDefinitions.has(at)) {
    return undefined;
  }
  const definedCte = statement.ctes.find((c) => c.token === at);
  if (definedCte) {
    return cteTarget(statement, definedCte);
  }
  const definedAlias = statement.items.find((entry) => entry.alias === at);
  if (definedAlias) {
    return aliasTarget(statement, catalog, definedAlias);
  }

  // Part of the name of a FROM entry.
  const entry = statement.items.find((e) => e.name.includes(chain[0]));
  if (entry) {
    if (at !== entry.name[entry.name.length - 1]) {
      return undefined;
    }
    return itemSource(statement, catalog, entry);
  }

  if (last !== at) {
    // A qualifier: the table of `t.col` or `s.t.col`. A schema alone says nothing.
    if (!qualified) {
      const named = entryNamed(statement, name, at);
      if (named) {
        return named.alias !== undefined ? aliasTarget(statement, catalog, named) : itemSource(statement, catalog, named);
      }
      return undefined;
    }
    return findRelation(catalog, name, names[names.length - 2]);
  }

  const called = isPunct(tokens[at + 1], '(');
  if (qualified) {
    if (called) {
      return findFunction(catalog, name, names[names.length - 2]);
    }
    if (chain.length > 2) {
      const [schema, table] = names.slice(-3, -1);
      return catalog.hasColumn(schema, table, name) ? { kind: 'column', schema, table, column: name } : undefined;
    }
    const named = entryNamed(statement, names[0], chain[0]);
    if (named) {
      return columnOf(statement, catalog, named, name);
    }
    return findRelation(catalog, name, names[0]);
  }

  if (token.kind === 'word' && PG_RESERVED_WORDS.has(name)) {
    return undefined;
  }
  const previous = tokens[at - 1];
  const before = word(tokens, at - 1);
  // A type in a cast, or the name of an output column.
  if (isPunct(previous, '::') || before === 'as') {
    return undefined;
  }
  const written = writtenColumn(statement, at);
  if (written) {
    return columnOf(statement, catalog, written, name);
  }
  if (BEFORE_RELATION.has(before) && !(before === 'on' && entryNamed(statement, name, at))) {
    const relation = findRelation(catalog, name);
    if (relation && !(before === 'on' && statement.items.some((e) => columnOf(statement, catalog, e, name)))) {
      return relation;
    }
  }
  if (called) {
    return findFunction(catalog, name);
  }
  // `count(*) total`, `price total`: an alias without AS.
  if (previous && !endsDistinctOn(tokens, at - 1) && (isPunct(previous, ')') || previous.kind === 'literal' || previous.kind === 'quoted' || (previous.kind === 'word' && (before === 'end' || !BEFORE_COLUMN.has(before))))) {
    return undefined;
  }
  const named = entryNamed(statement, name, at);
  if (named?.alias !== undefined && tokens[named.alias].value === name) {
    return bareColumn(statement, catalog, name, at) ?? aliasTarget(statement, catalog, named);
  }
  return bareColumn(statement, catalog, name, at);
}

/** The tokens of the statement at `offset`, and which of them is the name there. */
function nameAt(sql: string, offset: number): { tokens: Token[]; at: number } | undefined {
  const range = statementRanges(sql).find((r) => offset >= r.start && offset < r.end)
    ?? (offset === sql.length ? statementRanges(sql).pop() : undefined);
  if (!range) {
    return undefined;
  }
  const tokens = tokenize(sql.slice(range.start, range.end)).map((t) => ({ ...t, start: t.start + range.start, end: t.end + range.start }));
  let at = tokens.findIndex((t) => offset >= t.start && offset < t.end);
  if (at < 0 || !isName(tokens[at])) {
    // The cursor right after a name still means that name.
    at = tokens.findIndex((t) => offset === t.end && isName(t));
  }
  if (at < 0 || !isName(tokens[at])) {
    return undefined;
  }
  return { tokens, at };
}

/** False in comments, strings and between words: nothing has to be looked up there. */
export function hasNameAt(sql: string, offset: number): boolean {
  return nameAt(sql, offset) !== undefined;
}

export function resolveSqlName(sql: string, offset: number, catalog: CatalogLookup): Resolution | undefined {
  const name = nameAt(sql, offset);
  if (!name) {
    return undefined;
  }
  const { tokens, at } = name;
  const found = target(read(tokens), catalog, at);
  return found && { target: found, span: span(tokens[at]) };
}

/** The schemas of the last `SET search_path` before `offset`, or nothing when there is none. */
export function searchPathSetIn(sql: string, offset: number, user: string): string[] | undefined {
  let path: string[] | undefined;
  for (const range of statementRanges(sql)) {
    if (range.end > offset) {
      break;
    }
    const tokens = tokenize(sql.slice(range.start, range.end));
    let i = word(tokens, 0) === 'set' ? 1 : -1;
    if (i < 0) {
      if (word(tokens, 0) === 'reset' && ['search_path', 'all'].includes(word(tokens, 1))) {
        path = undefined;
      }
      continue;
    }
    if (word(tokens, i) === 'session' || word(tokens, i) === 'local') {
      i++;
    }
    if (word(tokens, i) !== 'search_path' || (word(tokens, i + 1) !== 'to' && !isPunct(tokens[i + 1], '='))) {
      continue;
    }
    const raw = sql.slice(range.start, range.end);
    const schemas = tokens.slice(i + 2)
      .filter((t) => t.kind !== 'punct')
      .map((t) => (t.kind === 'literal' ? raw.slice(t.start, t.end).replace(/^'|'$/g, '') : t.value))
      .map((s) => (s === '$user' ? user : s));
    path = schemas.length === 1 && schemas[0] === 'default' ? undefined : schemas;
  }
  return path;
}
