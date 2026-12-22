/**
 * Finds every catalog / statistics query in a source tree and checks it against
 * a real server. Used by the query compatibility tests of core and pro.
 *
 * A query is covered in one of two ways:
 *  - a driver in the test calls the real product function and the statement it
 *    sends runs without error (needed for version-dependent SQL), or
 *  - the statement is taken from the source file as written and PREPAREd, which
 *    resolves every relation, column and function without running anything.
 * A new query in a scanned file is therefore picked up automatically, and one
 * that cannot be checked either way fails the test.
 */
import * as fs from 'fs';
import * as path from 'path';
import * as ts from 'typescript';
import { Client } from 'pg';
import { SqlParser } from '../../../providers/kernel/SqlParser';

export interface SourceStatement {
  /** `relative/path.ts:line` */
  where: string;
  file: string;
  /** Statement with `${…}` interpolations left in place. */
  template: string;
}

const CATALOG = /\bpg_[a-z_]+|\binformation_schema\b/i;
/** Text that reads from a catalog, whether or not it is a whole statement. */
const CATALOG_READ = /\b(FROM|JOIN)\s+(pg_catalog\.|information_schema\.|pg_)\w+/i;
const STATEMENT = /^(SELECT|WITH|SHOW|EXPLAIN)\b/i;

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== 'test' && entry.name !== 'node_modules') {
        walk(full, out);
      }
    } else if (full.endsWith('.ts') && !full.endsWith('.d.ts')) {
      out.push(full);
    }
  }
  return out;
}

/** Modern branch of each `version ? modern : old` interpolation, for preparing from source. */
const modernBranches = new Map<string, string>();

/** `${…}` for an expression. */
function interpolation(node: ts.Expression, sf: ts.SourceFile): string {
  const key = node.getText(sf).replace(/[{}]/g, '').replace(/\s+/g, ' ');
  if (ts.isConditionalExpression(node) && /ver/i.test(node.condition.getText(sf))) {
    const modern = literalText(node.whenTrue, sf);
    if (modern !== undefined) {
      modernBranches.set(key, modern);
    }
  }
  return '${' + key + '}';
}

/** The text of a literal or `+` chain, or undefined when the node is neither. */
function literalText(node: ts.Node, sf: ts.SourceFile): string | undefined {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
    return node.text;
  }
  if (ts.isTemplateExpression(node)) {
    return node.head.text + node.templateSpans
      .map((s) => interpolation(s.expression, sf) + s.literal.text)
      .join('');
  }
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    const left = literalText(node.left, sf);
    const right = literalText(node.right, sf);
    if (left === undefined && right === undefined) {
      return undefined;
    }
    return (left ?? interpolation(node.left, sf)) + (right ?? interpolation(node.right, sf));
  }
  return undefined;
}

const stripLeadingComments = (sql: string): string => sql.replace(/^(\s|--[^\n]*(\n|$)|\/\*[\s\S]*?\*\/)+/, '');

export interface ScanResult {
  statements: SourceStatement[];
  /** Catalog reads that are not a whole statement (predicates, sub-selects). */
  fragments: SourceStatement[];
}

export function scanSources(root: string): ScanResult {
  const statements: SourceStatement[] = [];
  const fragments: SourceStatement[] = [];
  for (const file of walk(root)) {
    const sf = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
    const relative = path.relative(root, file).split(path.sep).join('/');
    const visit = (node: ts.Node): void => {
      const text = literalText(node, sf);
      if (text === undefined) {
        ts.forEachChild(node, visit);
        return;
      }
      if (!CATALOG.test(text)) {
        ts.forEachChild(node, visit);
        return;
      }
      const where = `${relative}:${sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1}`;
      let whole = false;
      for (const part of SqlParser.splitSqlStatements(text)) {
        const template = stripLeadingComments(part).replace(/;\s*$/, '').trim();
        if (STATEMENT.test(template) && CATALOG.test(template) && /\bFROM\b|^SHOW\b|\bpg_\w+\s*\(/i.test(template)) {
          statements.push({ where, file: relative, template });
          whole = true;
        }
      }
      if (!whole && CATALOG_READ.test(text) && /\bSELECT\b|\bJOIN\s+pg_/i.test(text)) {
        fragments.push({ where, file: relative, template: text.trim() });
      }
    };
    visit(sf);
  }
  return { statements, fragments };
}

const normalize = (sql: string): string => sql.replace(/\s+/g, ' ').trim().replace(/;$/, '').trim();

/** Matches any SQL the product could have produced from `template`. */
function templatePattern(template: string): RegExp {
  const parts = normalize(template).split(/\$\{[^{}]*\}/);
  return new RegExp('^' + parts.map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*?') + '$', 'i');
}

export interface Executed {
  sql: string;
  error?: string;
}

/** A client that records every statement, including errors the product code swallows. */
export function recordingClient(client: Client, log: Executed[]): any {
  return {
    query: async (query: any, params?: any[]) => {
      const sql: string = typeof query === 'string' ? query : query.text;
      try {
        const result = await client.query(query, params);
        log.push({ sql });
        return result;
      } catch (error: any) {
        log.push({ sql, error: error.message });
        throw error;
      }
    },
    on: () => undefined,
    off: () => undefined,
    removeListener: () => undefined,
    release: () => undefined,
  };
}

export interface CheckOptions {
  client: Client;
  root: string;
  executed: Executed[];
  /**
   * Values for `${…}` interpolations that the default guess gets wrong, keyed by
   * the expression as written. A `file.ts|expression` key applies to one file.
   */
  values: Record<string, string>;
  /** Statements that need something a plain server lacks, with the reason. */
  unavailable: Array<{ match: RegExp; reason: string }>;
}

/**
 * A plausible value for an interpolation, for the fixture that
 * catalogFixture.ts creates: schema `fix`, table `parent`.
 */
function guess(before: string, expression: string): string {
  if (/\bIN\s*\(\s*$/i.test(before)) {
    return "'r'";
  }
  if (/schema|nsp/i.test(expression)) {
    return 'fix';
  }
  const quoted = /'[^']*$|"[^"]*$/.test(before.replace(/'[^']*'|"[^"]*"/g, ''));
  if (/\b(LIMIT|OFFSET)\s*$/i.test(before) || /limit|count|version/i.test(expression)) {
    return '10';
  }
  if (/oid$/i.test(expression)) {
    return '1';
  }
  if (/table|name|rel|view|object/i.test(expression)) {
    return quoted || /\.\s*$/.test(before) ? 'parent' : 'fix.parent';
  }
  return 'fix';
}

function render(statement: SourceStatement, values: Record<string, string>): string {
  let out = '';
  let last = 0;
  const re = /\$\{([^{}]*)\}/g;
  for (let m = re.exec(statement.template); m; m = re.exec(statement.template)) {
    out += statement.template.slice(last, m.index);
    const expression = m[1];
    out += values[`${statement.file}|${expression}`] ?? values[expression]
      ?? modernBranches.get(expression) ?? guess(out, expression);
    last = re.lastIndex;
  }
  out += statement.template.slice(last);
  return out.includes('${') && out !== statement.template ? render({ ...statement, template: out }, values) : out;
}

/** Returns one line per problem; an empty array means every query works on this server. */
export async function checkCatalogQueries(options: CheckOptions): Promise<string[]> {
  const { client, root, executed, values, unavailable } = options;
  const problems: string[] = [];
  const { statements, fragments } = scanSources(root);
  const ran = executed.map((e) => ({ ...e, key: normalize(e.sql) }));
  const usedUnavailable = new Set<RegExp>();
  let prepared = 0;

  for (const e of ran) {
    const skip = unavailable.find((u) => u.match.test(e.sql));
    if (skip) {
      usedUnavailable.add(skip.match);
    } else if (e.error) {
      problems.push(`driven query failed: ${e.error}\n      ${e.key.slice(0, 200)}`);
    }
  }

  for (const statement of statements) {
    const skip = unavailable.find((u) => u.match.test(statement.template));
    if (skip) {
      usedUnavailable.add(skip.match);
      continue;
    }
    const pattern = templatePattern(statement.template);
    // A template that is mostly interpolation would match anything.
    const specific = statement.template.replace(/\$\{[^}]*\}/g, '').length > 40;
    if (specific && ran.some((e) => !e.error && pattern.test(e.key))) {
      continue;
    }
    const sql = render(statement, values);
    try {
      if (/^SHOW\b/i.test(sql)) {
        await client.query(sql);
      } else {
        await client.query(`PREPARE catalog_check_${++prepared} AS ${sql}`);
        await client.query(`DEALLOCATE catalog_check_${prepared}`);
      }
    } catch (error: any) {
      problems.push(`${statement.where}: ${error.message}\n      ${normalize(sql).slice(0, 200)}`);
    }
  }

  // A fragment only counts as checked when some driven statement contains it.
  for (const fragment of fragments) {
    const skip = unavailable.find((u) => u.match.test(fragment.template));
    if (skip) {
      usedUnavailable.add(skip.match);
      continue;
    }
    const inner = templatePattern(fragment.template).source.slice(1, -1);
    if (!ran.some((e) => !e.error && new RegExp(inner, 'i').test(e.key))) {
      problems.push(`${fragment.where}: query fragment that no driver runs\n      ${normalize(fragment.template).slice(0, 200)}`);
    }
  }

  for (const u of unavailable) {
    if (!usedUnavailable.has(u.match)) {
      problems.push(`stale exception, nothing matches ${u.match} (${u.reason})`);
    }
  }

  return problems;
}
