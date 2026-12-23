import { expect } from 'chai';
import { fileStatements, findPsqlCommand, locateRun, runnableSql, statementAt } from '../../features/sqlFile/sqlFileStatements';

/** `|` marks the cursor; the second value is the statement that must run. */
const CASES: Array<[name: string, text: string, expected: string | undefined]> = [
  ['inside the only statement', 'SELECT |1;', 'SELECT 1;'],
  ['no semicolon', 'SELECT 1|', 'SELECT 1'],
  ['right behind the semicolon', 'SELECT 1;|\nSELECT 2;', 'SELECT 1;'],
  ['spaces behind the semicolon', 'SELECT 1;  |\nSELECT 2;', 'SELECT 1;'],
  ['start of the next line', 'SELECT 1;\n|SELECT 2;', 'SELECT 2;'],
  ['indentation of the next statement', 'SELECT 1;\n  |  SELECT 2;', 'SELECT 2;'],
  ['two statements on one line, first', 'SELECT |1; SELECT 2;', 'SELECT 1;'],
  ['two statements on one line, second', 'SELECT 1; SEL|ECT 2;', 'SELECT 2;'],
  ['touching statements, at the border', 'SELECT 1;|SELECT 2;', 'SELECT 1;'],
  ['empty line between', 'SELECT 1;\n|\nSELECT 2;', 'SELECT 1;'],
  ['before the first statement', '\n|\n  SELECT 1;', 'SELECT 1;'],
  ['after the last statement', 'SELECT 1;\n\n\n|', 'SELECT 1;'],
  ['semicolon in a string', "SELECT 'a;b|', 2; SELECT 3;", "SELECT 'a;b', 2;"],
  ['doubled quote', "SELECT 'it''s; |'; SELECT 2;", "SELECT 'it''s; ';"],
  ['escaped quote in an E string', "SELECT E'\\'; |'; SELECT 2;", "SELECT E'\\'; ';"],
  ['backslash in a plain string', "SELECT 'C:\\'; SELECT |2;", 'SELECT 2;'],
  ['semicolon in a quoted name', 'SELECT ";|" FROM t; SELECT 2;', 'SELECT ";" FROM t;'],
  ['semicolon in a line comment', 'SELECT 1 -- a; b|\n, 2; SELECT 3;', 'SELECT 1 -- a; b\n, 2;'],
  ['semicolon in a nested comment', 'SELECT /* a; /* b; */ |c; */ 1; SELECT 2;', 'SELECT /* a; /* b; */ c; */ 1;'],
  ['comment above a statement', 'SELECT 1;\n-- the |second\nSELECT 2;', '-- the second\nSELECT 2;'],
  ['comment after the last statement', 'SELECT 1;\n-- do|ne', 'SELECT 1;'],
  ['dollar body', 'DO $$ BEGIN PERFORM 1; |PERFORM 2; END $$; SELECT 3;', 'DO $$ BEGIN PERFORM 1; PERFORM 2; END $$;'],
  ['nested dollar tags', 'DO $a$ BEGIN EXECUTE $b$ SELECT 1; $b$; |END $a$; SELECT 2;', 'DO $a$ BEGIN EXECUTE $b$ SELECT 1; $b$; END $a$;'],
  ['name with a dollar sign', 'SELECT a$b; SELECT |c$d;', 'SELECT c$d;'],
  [
    'BEGIN ATOMIC body',
    'CREATE FUNCTION f() RETURNS int BEGIN ATOMIC SELECT 1; |SELECT 2; END; SELECT 3;',
    'CREATE FUNCTION f() RETURNS int BEGIN ATOMIC SELECT 1; SELECT 2; END;',
  ],
  ['transaction block is several statements', 'BEGIN; UPD|ATE t SET a = 1; COMMIT;', 'UPDATE t SET a = 1;'],
  ['rule with two actions', 'CREATE RULE r AS ON INSERT TO t DO (SELECT 1; |SELECT 2); SELECT 3;', 'CREATE RULE r AS ON INSERT TO t DO (SELECT 1; SELECT 2);'],
  ['Windows line endings', 'SELECT 1;\r\n|SELECT 2;\r\n', 'SELECT 2;'],
  ['stray semicolons', ';;\nSELECT |1;;', 'SELECT 1;'],
  ['characters outside the BMP', "SELECT '😀;'; SELECT |2;", 'SELECT 2;'],
  ['unfinished string', "SELECT 'a; |b", "SELECT 'a; b"],
  ['only comments', '-- noth|ing\n/* here */', undefined],
  ['empty file', '|', undefined],
];

describe('statement at the cursor', () => {
  for (const [name, marked, expected] of CASES) {
    it(name, () => {
      const offset = marked.indexOf('|');
      const source = marked.replace('|', '');
      const found = statementAt(source, offset);
      expect(found?.text).to.equal(expected);
      if (found) {
        expect(source.slice(found.start, found.start + found.text.length)).to.equal(found.text);
      }
    });
  }

  it('prefers a selection, but not an empty one', () => {
    const source = 'SELECT 1 + 2;';
    expect(runnableSql(source, 0, 8)).to.deep.equal({ text: 'SELECT 1', start: 0 });
    expect(runnableSql(source, 6, 7)?.text).to.equal('SELECT 1 + 2;');
  });

  it('lists the statements of a file without comment-only parts', () => {
    expect(fileStatements('-- a\n;\nSELECT 1;\n/* b */').map((s) => s.text)).to.deep.equal(['SELECT 1;']);
  });
});

describe('psql commands', () => {
  it('finds commands on their own line and at the end of a query', () => {
    expect(findPsqlCommand('SELECT 1;\n\\d+ t')).to.deep.equal({ command: '\\d+', offset: 10 });
    expect(findPsqlCommand("SELECT 'x' \\gexec")?.command).to.equal('\\gexec');
  });
  it('ignores backslashes in strings, bodies and comments', () => {
    expect(findPsqlCommand("SELECT E'\\n', 'C:\\x', $$ \\d $$ -- \\d\n/* \\d */")).to.equal(undefined);
  });
});

describe('locateRun', () => {
  it('follows text that moved, and gives up when it is gone or not unique', () => {
    const run = { text: 'SELECT 1', start: 0 };
    expect(locateRun('SELECT 1', run)).to.equal(0);
    expect(locateRun('-- new\nSELECT 1', run)).to.equal(7);
    expect(locateRun('x SELECT 1 SELECT 1', run)).to.equal(undefined);
    expect(locateRun('SELECT 2', run)).to.equal(undefined);
  });
});
