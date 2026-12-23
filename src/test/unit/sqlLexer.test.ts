import { expect } from 'chai';
import { lexSql, maskSql, statementRanges } from '../../lib/sqlLexer';
import { SqlParser } from '../../providers/kernel/SqlParser';
import { SqlSafetyAnalyzer } from '../../services/sqlSafety';

const kinds = (sql: string): string[] =>
  lexSql(sql).map((s) => `${s.kind}:${sql.slice(s.start, s.end)}${s.closed ? '' : ' (open)'}`);
const split = (sql: string): string[] => statementRanges(sql).map((r) => sql.slice(r.start, r.end).trim());

describe('sqlLexer', () => {
  it('covers the whole text without gaps', () => {
    const sql = "SELECT 'a', \"b\", $$c$$ -- d\n/* e */ FROM t";
    let at = 0;
    for (const s of lexSql(sql)) {
      expect(s.start).to.equal(at);
      at = s.end;
    }
    expect(at).to.equal(sql.length);
    expect(maskSql(sql, new Set(['code'] as const))).to.have.length(sql.length);
  });

  it('treats a backslash as an escape only in E strings', () => {
    expect(kinds("E'a\\'b' x")).to.deep.equal(['code:E', "string:'a\\'b'", 'code: x']);
    expect(kinds("'a\\' x")).to.deep.equal(["string:'a\\'", 'code: x']);
    expect(kinds("some'a\\' x")).to.deep.equal(['code:some', "string:'a\\'", 'code: x']);
  });

  it('continues a string over a line break, keeping its escape mode', () => {
    expect(kinds("E'a'\n  'b\\'c' x")).to.deep.equal(['code:E', "string:'a'\n  'b\\'c'", 'code: x']);
    expect(kinds("'a' 'b'")).to.deep.equal(["string:'a'", 'code: ', "string:'b'"]);
  });

  it('ends a quoted name only at a double quote', () => {
    expect(kinds('"it\'s ""x""" y')).to.deep.equal(['identifier:"it\'s ""x"""', 'code: y']);
  });

  it('nests block comments', () => {
    expect(kinds('/* a /* b */ c */ d')).to.deep.equal(['block-comment:/* a /* b */ c */', 'code: d']);
  });

  it('ends a line comment at a line feed or a carriage return', () => {
    expect(kinds('-- a\rb')).to.deep.equal(['line-comment:-- a', 'code:\rb']);
  });

  it('knows dollar tags of any length, and names and parameters that contain a dollar sign', () => {
    expect(kinds('$a_long_tag_1$ x; $$ $a_long_tag_1$;')).to.deep.equal([
      'dollar:$a_long_tag_1$ x; $$ $a_long_tag_1$',
      'code:;',
    ]);
    expect(kinds('a$b$ + $1')).to.deep.equal(['code:a$b$ + $1']);
    expect(kinds('$1$x')).to.deep.equal(['code:$1$x']);
  });

  it('reports what is left open', () => {
    expect(kinds("'a")).to.deep.equal(["string:'a (open)"]);
    expect(kinds('$$a')).to.deep.equal(['dollar:$$a (open)']);
    expect(kinds('/* a')).to.deep.equal(['block-comment:/* a (open)']);
  });
});

describe('statementRanges', () => {
  it('keeps a procedure as pg_get_functiondef prints it in one piece', () => {
    const sql = 'CREATE PROCEDURE p()\nLANGUAGE plpgsql AS $procedure$\nBEGIN\n  PERFORM 1;\nEND;\n$procedure$;';
    expect(split(`${sql}\nSELECT 1;`)).to.deep.equal([sql, 'SELECT 1;']);
  });

  it('keeps BEGIN ATOMIC bodies in one piece, with CASE inside', () => {
    const sql =
      'CREATE OR REPLACE FUNCTION f(a int) RETURNS int BEGIN ATOMIC\n SELECT CASE WHEN a > 0 THEN 1 ELSE 2 END;\n SELECT 2;\nEND;';
    expect(split(`${sql} SELECT 3`)).to.deep.equal([sql, 'SELECT 3']);
  });

  it('still splits an ordinary transaction block', () => {
    expect(split('BEGIN; SELECT 1; END;')).to.deep.equal(['BEGIN;', 'SELECT 1;', 'END;']);
  });

  it('keeps a rule with several actions in one piece', () => {
    const sql = 'CREATE RULE r AS ON INSERT TO t DO ALSO (SELECT 1; SELECT 2);';
    expect(split(`${sql} SELECT 3`)).to.deep.equal([sql, 'SELECT 3']);
  });

  it('does not let an unclosed parenthesis swallow the next statement', () => {
    expect(split('SELECT (1; SELECT 2')).to.deep.equal(['SELECT (1;', 'SELECT 2']);
  });
});

describe('statement checks', () => {
  const analyzer = SqlSafetyAnalyzer.getInstance();

  it('still replaces psql variables, and leaves quoted names alone', () => {
    const out = SqlParser.substituteQuotedPsqlVariables(`SELECT :'a', ":x", :"b"`, { a: "1'2", b: 'c' });
    expect(out).to.deep.equal({ text: `SELECT '1''2', ":x", "c"`, paramNames: ['a', 'b'] });
    expect(SqlParser.detectParameters('SELECT ":x", $1, \':y\', :z').named).to.deep.equal(['z']);
  });

  it('accepts reads whose quoted names look like keywords', () => {
    expect(analyzer.isReadOnlyQuery('SELECT "update", \'into\' FROM t')).to.equal(true);
    expect(analyzer.isReadOnlyQuery('EXPLAIN (ANALYZE) SELECT 1')).to.equal(true);
  });

  it('counts statements that create a table or run a prepared one as writes', () => {
    expect(analyzer.isReadOnlyQuery('SELECT * INTO copy FROM t')).to.equal(false);
    expect(analyzer.isReadOnlyQuery('EXPLAIN ANALYZE EXECUTE p')).to.equal(false);
  });

  it('ignores comments inside function bodies when it looks for risky commands', () => {
    expect(analyzer.analyzeQuery('DO $$ BEGIN -- DROP TABLE t\n PERFORM 1; END $$').operations).to.have.length(0);
    expect(analyzer.analyzeQuery("DO $$ BEGIN EXECUTE 'DROP TABLE t'; END $$").operations).to.have.length(1);
  });
});
