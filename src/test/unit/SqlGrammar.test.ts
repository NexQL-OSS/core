import { expect } from 'chai';
import * as fs from 'fs';
import * as path from 'path';
import * as oniguruma from 'vscode-oniguruma';
import { IGrammar, INITIAL, Registry } from 'vscode-textmate';

const ROOT = path.resolve(__dirname, '../../..');
const FIXTURES = path.join(__dirname, 'fixtures/grammar');
// GRAMMAR_PATH runs the same expectations against another copy of the grammar.
const GRAMMAR = process.env.GRAMMAR_PATH || path.join(ROOT, 'syntaxes/nexql-studio-sql.tmLanguage.json');
const SCOPE = 'source.nexql-studio-sql';

interface Token {
  line: number;
  start: number;
  text: string;
  scopes: string[];
}

let grammar: IGrammar;

function tokenize(source: string): Token[] {
  const tokens: Token[] = [];
  let stack = INITIAL;
  source.split(/\r?\n/).forEach((text, line) => {
    const result = grammar.tokenizeLine(text, stack);
    stack = result.ruleStack;
    for (const t of result.tokens) {
      tokens.push({ line, start: t.startIndex, text: text.slice(t.startIndex, t.endIndex), scopes: t.scopes.slice(1) });
    }
  });
  return tokens;
}

/** Scopes at the first character of the nth (0-based) occurrence of `needle`. */
function scopesAt(source: string, needle: string, nth = 0): string {
  let index = -1;
  for (let i = 0; i <= nth; i++) {
    index = source.indexOf(needle, index + 1);
    expect(index, `"${needle}" #${nth} in ${source}`).to.be.at.least(0);
  }
  const before = source.slice(0, index).split('\n');
  const line = before.length - 1;
  const column = before[line].length;
  const token = tokenize(source).filter(t => t.line === line && t.start <= column).pop();
  return token ? token.scopes.join(' ') : '';
}

function has(source: string, needle: string, scope: string, nth = 0): void {
  expect(scopesAt(source, needle, nth), `${needle} in ${source}`).to.contain(scope);
}

function lacks(source: string, needle: string, scope: string, nth = 0): void {
  expect(scopesAt(source, needle, nth), `${needle} in ${source}`).to.not.contain(scope);
}

const FUNCTION = 'entity.name.function';
const BUILTIN = 'support.function';
const TABLE = 'entity.name.type.table.sql';
const SCHEMA = 'entity.name.namespace.schema.sql';
const QUOTED = 'identifier.quoted.sql';
const KEYWORD = 'keyword.';
const TYPE = 'storage.type.sql';
const STRING = 'string.quoted.single';
const BODY = 'meta.embedded.block.plpgsql';

function snapshot(source: string): string {
  const lines = source.replace(/\n$/, '').split('\n');
  const tokens = tokenize(lines.join('\n'));
  return lines.map((text, line) => [
    `> ${text}`,
    ...tokens
      .filter(t => t.line === line && t.text.trim())
      .map(t => `    ${JSON.stringify(t.text)} ${t.scopes.join(' ') || '-'}`),
  ].join('\n')).join('\n') + '\n';
}

describe('SQL grammar scopes', () => {
  before(async () => {
    const wasm = fs.readFileSync(require.resolve('vscode-oniguruma/release/onig.wasm'));
    await oniguruma.loadWASM(wasm.buffer.slice(wasm.byteOffset, wasm.byteOffset + wasm.byteLength) as ArrayBuffer);
    const raw = JSON.parse(fs.readFileSync(GRAMMAR, 'utf8'));
    const registry = new Registry({
      onigLib: Promise.resolve({
        createOnigScanner: (patterns: string[]) => new oniguruma.OnigScanner(patterns),
        createOnigString: (s: string) => new oniguruma.OnigString(s),
      }),
      loadGrammar: async () => raw,
    });
    grammar = (await registry.loadGrammar(SCOPE))!;
  });

  describe('snapshots', () => {
    for (const file of fs.readdirSync(FIXTURES).filter(f => f.endsWith('.sql'))) {
      it(file, () => {
        const actual = snapshot(fs.readFileSync(path.join(FIXTURES, file), 'utf8').replace(/\r\n/g, '\n'));
        const expected = path.join(FIXTURES, file.replace(/\.sql$/, '.tokens'));
        if (process.env.UPDATE_GRAMMAR_SNAPSHOTS === '1') {
          fs.writeFileSync(expected, actual);
        }
        expect(actual).to.equal(fs.readFileSync(expected, 'utf8').replace(/\r\n/g, '\n'));
      });
    }
  });

  describe('functions', () => {
    it('scopes calls, plain and schema-qualified', () => {
      has('SELECT my_fn(1)', 'my_fn', FUNCTION);
      has('SELECT public.my_fn (1)', 'my_fn', FUNCTION);
      has('SELECT public.my_fn(1)', 'public', SCHEMA);
      has('CREATE FUNCTION app.settle(p int)', 'settle', FUNCTION);
    });

    it('scopes built-ins as support.function', () => {
      has('SELECT count(*), coalesce(a, 0), left(b, 1)', 'count', BUILTIN);
      has('SELECT count(*), coalesce(a, 0), left(b, 1)', 'coalesce', BUILTIN);
      has('SELECT left(b, 1)', 'left', BUILTIN);
    });

    it('leaves keywords before a parenthesis as keywords', () => {
      for (const word of ['IN', 'VALUES', 'EXISTS', 'ANY', 'USING', 'AS', 'ON', 'OVER', 'FILTER']) {
        has(`x ${word} (1)`, word, KEYWORD);
        lacks(`x ${word} (1)`, word, FUNCTION);
      }
    });

    it('leaves types with a length as types', () => {
      has('a varchar(10)', 'varchar', TYPE);
      has('a numeric(10,2)', 'numeric', TYPE);
      lacks('a numeric(10,2)', 'numeric', FUNCTION);
    });
  });

  describe('tables', () => {
    it('scopes the name after each introducing keyword', () => {
      for (const sql of [
        'SELECT * FROM users', 'SELECT * FROM a JOIN users ON 1', 'INSERT INTO users (id) VALUES (1)',
        'UPDATE users SET a = 1', 'DROP TABLE IF EXISTS users', 'SELECT * FROM ONLY users',
        'a int REFERENCES users (id)', 'TRUNCATE TABLE users', 'CREATE INDEX i ON users (id)',
        'MERGE INTO users u USING s ON 1',
      ]) {
        has(sql, 'users', TABLE);
      }
    });

    it('gives the schema its own scope', () => {
      has('SELECT * FROM app.users', 'app', SCHEMA);
      has('SELECT * FROM app.users', 'users', TABLE);
      has('INSERT INTO app.users(id)', 'users', TABLE);
    });

    it('follows comma lists and aliases', () => {
      const sql = 'SELECT * FROM a x, b AS y, s.c WHERE 1';
      has(sql, 'a x', TABLE);
      has(sql, 'b AS', TABLE);
      has(sql, 'c WHERE', TABLE);
      lacks(sql, 'x,', TABLE);
      lacks(sql, 'y,', TABLE);
      has(sql, 'WHERE', KEYWORD);
    });

    it('finds a name on the line after FROM', () => {
      has('SELECT *\nFROM\n  users\nORDER BY 1', 'users', TABLE);
      has('SELECT *\nFROM\n  users\nORDER BY 1', 'ORDER', KEYWORD);
    });

    it('does not take functions, variables or expression operands for tables', () => {
      lacks('SELECT * FROM generate_series(1, 2)', 'generate_series', TABLE);
      lacks('SELECT extract(epoch FROM created_at)', 'created_at', TABLE);
      lacks('a IS DISTINCT FROM b', 'b', TABLE);
      lacks('DO $$ BEGIN SELECT 1 INTO v_total; END $$', 'v_total', TABLE);
      has('DO $$ BEGIN INSERT INTO users VALUES (1); END $$', 'users', TABLE);
      has('SELECT 1 FOR UPDATE SKIP LOCKED', 'SKIP', KEYWORD);
    });
  });

  describe('quoted identifiers', () => {
    it('have their own scope and are never strings', () => {
      for (const sql of ['SELECT "Name"', 'SELECT * FROM "Name"', 'SELECT s."Name"']) {
        has(sql, 'Name', QUOTED);
        lacks(sql, 'Name', 'string');
      }
      has('SELECT * FROM "Name"', 'Name', TABLE);
    });

    it('handle a doubled quote', () => {
      const sql = 'SELECT "a""b" x, 1';
      has(sql, '""', 'constant.character.escape');
      has(sql, 'b"', QUOTED);
      lacks(sql, 'x', QUOTED);
    });
  });

  describe('literals and comments', () => {
    it('escapes a quote by doubling it, not by backslash', () => {
      const sql = "SELECT 'it''s', 'C:\\', 42";
      has(sql, "''", 'constant.character.escape');
      has(sql, 's\'', STRING);
      has(sql, '42', 'constant.numeric');
    });

    it('allows backslash escapes in E strings only', () => {
      const sql = "SELECT E'a\\'b', 42";
      has(sql, "\\'", 'constant.character.escape');
      has(sql, 'b', STRING);
      has(sql, '42', 'constant.numeric');
    });

    it('scopes prefixed strings', () => {
      for (const sql of ["U&'d'", "B'1'", "X'F'", "E'x'"]) {
        has(sql, sql.charAt(0), STRING);
      }
    });

    it('nests block comments', () => {
      const sql = '/* a /* b */ c */ SELECT';
      has(sql, 'c', 'comment.block');
      has(sql, 'SELECT', KEYWORD);
      has('x -- y', 'y', 'comment.line');
    });

    it('scopes numbers and parameters', () => {
      for (const n of ['1', '1.5', '.5', '1e-3', '1_000', '0xFF', '0o17', '0b10']) {
        has(`SELECT ${n};`, n, 'constant.numeric');
        expect(tokenize(`SELECT ${n};`).map(t => t.text)).to.include(n);
      }
      has('SELECT $1', '$1', 'variable.parameter');
      has('SELECT :name', ':name', 'variable.parameter');
    });

    it('scopes casts, their types and operators', () => {
      has('a::text', '::', 'keyword.operator');
      has('a::text', 'text', TYPE);
      has('a::public.mood', 'mood', TYPE);
      has('a::public.mood', 'public', SCHEMA);
      has('a::double precision', 'precision', TYPE);
      has('a @> b', '@>', 'keyword.operator');
    });

    it('scopes psql backslash lines', () => {
      has('\\dt public.*', 'dt', 'meta.preprocessor');
    });
  });

  describe('dollar quoting', () => {
    it('highlights the body of $$ and $tag$', () => {
      for (const tag of ['$$', '$body$']) {
        for (const sql of [`AS ${tag} BEGIN END ${tag}; x`, `AS ${tag}\nBEGIN\nEND${tag}; SELECT`]) {
          has(sql, 'BEGIN', BODY);
          has(sql, 'BEGIN', KEYWORD);
          has(sql, 'END', KEYWORD);
          lacks(sql, ';', BODY);
        }
        has(`AS ${tag}\nBEGIN\n${tag}; SELECT`, 'SELECT', KEYWORD);
        lacks(`AS ${tag}\nBEGIN\n${tag}; SELECT`, 'SELECT', BODY);
      }
    });

    it('closes only on the same tag and nests another', () => {
      const sql = "AS $outer$\nx $inner$ select 'a' $inner$ ;\nIF\n$outer$ LANGUAGE sql";
      has(sql, 'select', BODY);
      has(sql, 'select', KEYWORD);
      has(sql, 'a\'', STRING);
      has(sql, 'IF', BODY);
      has(sql, 'IF', KEYWORD);
      lacks(sql, 'LANGUAGE', BODY);
      has(sql, 'LANGUAGE', KEYWORD);
    });

    it('is not ended or prolonged by quotes and comments in the body', () => {
      for (const sql of ["IS $$it's$$; SELECT", "IS $f$it's$f$; SELECT", "IS $$\nit's\n$$; SELECT",
        'DO $$\n-- x $$; SELECT', 'DO $$\n/* x $$; SELECT', 'DO $$\n"x $$; SELECT']) {
        has(sql, 'SELECT', KEYWORD);
        lacks(sql, 'SELECT', BODY);
        lacks(sql, 'SELECT', 'string');
      }
    });

    it('does not start inside an identifier', () => {
      const sql = 'SELECT a$b$, 1 FROM t';
      lacks(sql, ', 1', BODY);
      has(sql, 'FROM', KEYWORD);
    });
  });

  describe('keywords', () => {
    it('scopes PL/pgSQL keywords', () => {
      for (const word of ('DECLARE BEGIN END IF ELSIF ELSE LOOP WHILE FOR FOREACH EXIT CONTINUE RETURN NEXT QUERY '
        + 'RAISE NOTICE EXCEPTION PERFORM EXECUTE GET DIAGNOSTICS STRICT').split(' ')) {
        has(`DO $$\n  ${word} x;\n$$`, word, KEYWORD);
      }
    });

    it('scopes current PostgreSQL keywords', () => {
      for (const word of ('MERGE RETURNING GENERATED ALWAYS IDENTITY LATERAL FILTER WITHIN GROUP MATERIALIZED '
        + 'REPACK CONCURRENTLY IGNORE RESPECT NULLS WHERE').split(' ')) {
        has(`x ${word} y`, word, KEYWORD);
      }
    });
  });

  describe('long lines', () => {
    const units = ['SELECT a, ', 'FROM a, ', '(', "'", '"', '$$', '$a$ x ', 'aaaaaaaa', 'a.', '/*', 'extract( ',
      'FROM ' + ' '.repeat(50), 'trim(x ', '1_', "E'\\"];
    for (const unit of units) {
      it(`tokenises 20,000 characters of ${JSON.stringify(unit.slice(0, 12))} quickly`, function () {
        this.timeout(10000);
        const line = unit.repeat(Math.ceil(20000 / unit.length));
        const started = Date.now();
        const result = grammar.tokenizeLine(line, INITIAL);
        expect(Date.now() - started).to.be.below(2000);
        expect(result.stoppedEarly).to.equal(false);
      });
    }
  });
});
