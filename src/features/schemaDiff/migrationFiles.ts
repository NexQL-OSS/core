/**
 * Writes a planned migration as files: plain up and down SQL, or the layout of a
 * migration framework. Pure: the caller chooses where to save and writes them.
 */
import type { MigrationPlan, PlanStatement } from './migrationPlan';
import { commented, inComment } from './sqlText';
import { MIGRATION_FRAMEWORKS } from '../migrations/migrationFrameworks';

export type MigrationFormat =
  | 'plain' | 'flyway' | 'prisma' | 'drizzle' | 'alembic' | 'atlas' | 'knex' | 'rails' | 'golang-migrate';

export interface MigrationFile {
  /** Relative to the project root, with `/`. */
  path: string;
  content: string;
}

export interface MigrationFilesInput {
  up: MigrationPlan;
  down: MigrationPlan;
  format: MigrationFormat;
  name: string;
  date: Date;
  sourceSchema: string;
  targetSchema: string;
  /** Existing Alembic revision files, to chain the new one to their head. */
  alembicRevisions?: string[];
  knexTypeScript?: boolean;
  /** Existing golang-migrate directory. */
  directory?: string;
}

/** Formats offered for a project: plain and Flyway, then what was detected. */
export function migrationFormats(detected: string[]): { id: MigrationFormat; label: string; detected: boolean }[] {
  const named = (id: string) => MIGRATION_FRAMEWORKS.find((f) => f.id === id)?.name ?? id;
  const ids = [...new Set([...detected, 'plain', 'flyway'])];
  return ids.map((id) => ({
    id: id as MigrationFormat,
    label: id === 'plain' ? 'Plain SQL (up and down)' : named(id),
    detected: detected.includes(id),
  }));
}

/** drizzle-kit runs every migration in one transaction, which CONCURRENTLY refuses. */
export const supportsConcurrentIndexes = (format: MigrationFormat): boolean => format !== 'drizzle';

export const migrationSlug = (name: string): string =>
  name.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'schema_diff';

const timestamp = (date: Date, offset: number): string =>
  new Date(date.getTime() + offset * 1000).toISOString().replace(/\D/g, '').slice(0, 14);

/** The statement with its label, commented out when it is not selected. */
export function renderStatement(statement: PlanStatement): string {
  const lines = [`-- [${statement.label}]${statement.reason ? ` ${inComment(statement.reason)}` : ''}`];
  if (statement.dataLoss) {
    lines.push(`-- DATA LOSS: ${statement.dataLoss}`);
  }
  if (!statement.enabled) {
    lines.push('-- Not selected. Remove the "-- " below to run it.', commented(statement.sql));
  } else {
    lines.push(statement.sql);
  }
  return lines.join('\n');
}

function headerLines(input: MigrationFilesInput, plan: MigrationPlan, direction: 'up' | 'down'): string[] {
  const lines = [
    `NexQL Schema Diff: ${direction} migration "${input.name}"`,
    direction === 'up'
      ? `Changes schema ${input.sourceSchema} to match ${input.targetSchema}.`
      : `Takes schema ${input.sourceSchema} back to how it was before the up migration.`,
    'NexQL wrote this file and has not run it. Review every statement first.',
    'Owners, privileges and comments are not compared.',
  ];
  if (direction === 'down' && [...plan.main, ...plan.before, ...plan.after].some((s) => s.dataLoss)) {
    lines.push('Statements marked DATA LOSS do not bring back, or remove, data.');
  }
  if (plan.notes.length) {
    lines.push('', 'Notes:', ...plan.notes.map((n) => `  - ${n}`));
  }
  if (plan.unsupported.length) {
    lines.push('', 'Not compared or not supported (change these by hand):', ...plan.unsupported.map((u) => `  - ${u}`));
  }
  return lines.map(inComment);
}

const sqlComment = (lines: string[]): string => lines.map((l) => (l ? `-- ${l}` : '--')).join('\n');

/** Statements of the transaction, with the settings they need. */
function transactionBody(plan: MigrationPlan, restorePath: boolean): PlanStatement[] {
  if (plan.main.length === 0) {
    return [];
  }
  const setting = (sql: string): PlanStatement => ({ sql, label: 'safe', enabled: true });
  return [
    ...(restorePath
      ? [setting("SELECT set_config('nexql.search_path', current_setting('search_path'), true);")]
      : []),
    // Definitions name objects of the compared schema without a qualifier, and
    // functions may use objects that are created further down.
    setting(`SET LOCAL search_path TO ${plan.searchPath};`),
    setting('SET LOCAL check_function_bodies = false;'),
    ...plan.main,
    // The tool that runs the file may keep its history table on its own path.
    ...(restorePath
      ? [setting("SELECT set_config('search_path', current_setting('nexql.search_path'), true);")]
      : []),
  ];
}

const isSetting = (s: PlanStatement) => /^(SET LOCAL|SELECT set_config)/.test(s.sql);

const renderBody = (statements: PlanStatement[]): string =>
  statements.map((s) => (isSetting(s) ? s.sql : renderStatement(s))).join('\n\n');

export interface MigrationStep {
  transaction: boolean;
  statements: PlanStatement[];
}

/** What runs on its own, what runs in the transaction, in order. */
export function migrationSteps(plan: MigrationPlan, restorePath = false): MigrationStep[] {
  const main = transactionBody(plan, restorePath);
  return [
    ...plan.before.map((s) => ({ transaction: false, statements: [s] })),
    ...(main.length ? [{ transaction: true, statements: main }] : []),
    ...plan.after.map((s) => ({ transaction: false, statements: [s] })),
  ];
}

const wrapped = (step: MigrationStep): string =>
  step.transaction ? `BEGIN;\n\n${renderBody(step.statements)}\n\nCOMMIT;` : renderBody(step.statements);

function sqlScript(input: MigrationFilesInput, direction: 'up' | 'down', extra: string[] = []): string {
  const plan = input[direction];
  const steps = migrationSteps(plan);
  const body = steps.length ? steps.map(wrapped).join('\n\n') : '-- Nothing to change.';
  return `${sqlComment([...headerLines(input, plan, direction), ...extra])}\n\n${body}\n`;
}

const pyString = (value: string): string => JSON.stringify(value);
const lineComments = (mark: string, text: string): string => text.split('\n').map((l) => `${mark} ${l}`.trimEnd()).join('\n');

/** Code formats: enabled statements are calls, the rest stays a comment. */
function codeStatements(statements: PlanStatement[], mark: string, call: (sql: string) => string): string[] {
  return statements.map((s) => {
    if (isSetting(s)) {
      return call(s.sql);
    }
    const [label, ...rest] = renderStatement(s).split('\n');
    const about = [label, ...rest.filter((l) => l.startsWith('-- DATA LOSS:'))].map((l) => l.slice(3)).join('\n');
    return s.enabled
      ? `${lineComments(mark, about)}\n${call(s.sql)}`
      : `${lineComments(mark, about)}\n${lineComments(mark, `Not selected:\n${s.sql}`)}`;
  });
}

const indent = (text: string, by: string): string => text.split('\n').map((l) => (l ? by + l : l)).join('\n');

/** Heads of an Alembic history: revisions that no other revision follows. */
export function alembicHeads(files: string[]): string[] {
  const revisions: string[] = [];
  const followed = new Set<string>();
  for (const file of files) {
    const revision = /^revision\b[^=\n]*=\s*['"]([^'"]+)['"]/m.exec(file)?.[1];
    if (revision) {
      revisions.push(revision);
    }
    const down = /^down_revision\b[^=\n]*=\s*(\([^)]*\)|\[[^\]]*\]|['"][^'"]+['"])/m.exec(file)?.[1];
    for (const match of down?.matchAll(/['"]([^'"]+)['"]/g) ?? []) {
      followed.add(match[1]);
    }
  }
  return revisions.filter((r) => !followed.has(r));
}

function alembicFile(input: MigrationFilesInput, slug: string): MigrationFile {
  const revision = timestamp(input.date, 0);
  const heads = alembicHeads(input.alembicRevisions ?? []);
  const call = (sql: string) => `_run(${pyString(sql)})`;
  const body = (plan: MigrationPlan) => {
    const parts = migrationSteps(plan, true).map((step) => {
      const code = codeStatements(step.statements, '#', call).join('\n');
      // A `pass` keeps the block valid when every statement is a comment.
      return step.transaction
        ? `${code}`
        : `with op.get_context().autocommit_block():\n${indent(`${code}\npass`, '    ')}`;
    });
    return indent([...parts, 'pass'].join('\n'), '    ');
  };
  const chain = heads.length > 1
    ? `# TODO: the history has several heads (${heads.join(', ')}). Set down_revision before running.\n`
    : '';
  const content = `${lineComments('#', headerLines(input, input.up, 'up').join('\n'))}

from alembic import op

revision = ${pyString(revision)}
${chain}down_revision = ${heads.length === 1 ? pyString(heads[0]) : 'None'}
branch_labels = None
depends_on = None


def _run(sql):
    op.get_bind().exec_driver_sql(sql, execution_options={"no_parameters": True})


def upgrade():
${body(input.up)}


def downgrade():
${lineComments('    #', headerLines(input, input.down, 'down').join('\n'))}
${body(input.down)}
`;
  return { path: `alembic/versions/${revision}_${slug}.py`, content };
}

function knexFile(input: MigrationFilesInput, slug: string): MigrationFile {
  const ts = input.knexTypeScript === true;
  // knex reads every `?` of a raw query as a placeholder.
  const call = (db: string) => (sql: string) => `await ${db}.raw(${JSON.stringify(sql.replace(/\?/g, '\\?'))});`;
  const separate = input.up.before.length + input.up.after.length
    + input.down.before.length + input.down.after.length > 0;
  const body = (plan: MigrationPlan) => indent(migrationSteps(plan, true).map((step) => {
    if (!separate || !step.transaction) {
      return codeStatements(step.statements, '//', call('knex')).join('\n');
    }
    const code = codeStatements(step.statements, '//', call('trx')).join('\n');
    return `await knex.transaction(async (trx) => {\n${indent(code, '  ')}\n});`;
  }).join('\n'), '  ');
  const fn = (name: 'up' | 'down') => ts
    ? `export async function ${name}(knex: Knex): Promise<void> {\n${body(input[name])}\n}`
    : `exports.${name} = async function (knex) {\n${body(input[name])}\n};`;
  const config = ts ? 'export const config = { transaction: false };' : 'exports.config = { transaction: false };';
  const content = [
    lineComments('//', headerLines(input, input.up, 'up').join('\n')),
    ts ? "import type { Knex } from 'knex';" : undefined,
    separate ? config : undefined,
    fn('up'),
    lineComments('//', headerLines(input, input.down, 'down').join('\n')),
    fn('down'),
  ].filter(Boolean).join('\n\n');
  return { path: `migrations/${timestamp(input.date, 0)}_${slug}.${ts ? 'ts' : 'js'}`, content: `${content}\n` };
}

function railsFile(input: MigrationFilesInput, slug: string): MigrationFile {
  const call = (sql: string) => `execute <<-'NEXQL_SQL'\n${sql}\nNEXQL_SQL`;
  const separate = input.up.before.length + input.up.after.length
    + input.down.before.length + input.down.after.length > 0;
  // The heredoc text is not indented, so function bodies stay as they are.
  const body = (plan: MigrationPlan) => migrationSteps(plan, true).map((step) => {
    const code = codeStatements(step.statements, '#', call).join('\n');
    return separate && step.transaction ? `transaction do\n${code}\nend` : code;
  }).join('\n');
  const className = slug.split('_').map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join('');
  const content = `${lineComments('#', headerLines(input, input.up, 'up').join('\n'))}

class ${/^\d/.test(className) ? `Migration${className}` : className} < ActiveRecord::Migration[7.0]
${separate ? '  disable_ddl_transaction!\n\n' : ''}  def up
${body(input.up)}
  end

  def down
${lineComments('    #', headerLines(input, input.down, 'down').join('\n'))}
${body(input.down)}
  end
end
`;
  return { path: `db/migrate/${timestamp(input.date, 0)}_${slug}.rb`, content };
}

/** The first file is the one to show in the save dialog. */
export function renderMigrationFiles(input: MigrationFilesInput): MigrationFile[] {
  const slug = migrationSlug(input.name);
  const ts = (offset: number) => timestamp(input.date, offset);
  switch (input.format) {
    case 'plain':
      return [
        { path: `${ts(0)}_${slug}.up.sql`, content: sqlScript(input, 'up') },
        { path: `${ts(0)}_${slug}.down.sql`, content: sqlScript(input, 'down') },
      ];
    case 'alembic':
      return [alembicFile(input, slug)];
    case 'knex':
      return [knexFile(input, slug)];
    case 'rails':
      return [railsFile(input, slug)];
    default:
      return steppedFiles(input, slug);
  }
}

/** Tools that run each SQL file as one unit: one file for each step. */
function steppedFiles(input: MigrationFilesInput, slug: string): MigrationFile[] {
  const { format } = input;
  // These tools open the transaction themselves.
  const toolTransaction = format === 'flyway' || format === 'atlas' || format === 'drizzle';
  const found = migrationSteps(input.up, true);
  const steps = found.length ? found : [{ transaction: true, statements: [] }];
  const downSteps = migrationSteps(input.down, true);
  const downBody = downSteps.length
    ? downSteps.map((s) => (toolTransaction ? renderBody(s.statements) : wrapped(s))).join('\n\n')
    : '-- Nothing to change.';
  const downHeader = sqlComment(headerLines(input, input.down, 'down'));

  const files: MigrationFile[] = [];
  const extras: MigrationFile[] = [];
  steps.forEach((step, i) => {
    const last = i === steps.length - 1;
    const version = timestamp(input.date, i);
    const name = steps.length > 1 ? `${slug}_${i + 1}` : slug;
    const header = headerLines(input, input.up, 'up');
    if (steps.length > 1) {
      header.push('', `Step ${i + 1} of ${steps.length}${step.transaction ? '' : ': runs outside a transaction'}.`);
    }
    if (format === 'drizzle') {
      header.push('', 'Register this file with drizzle-kit (generate --custom) before drizzle-kit migrate.');
      if (!step.transaction) {
        header.push('drizzle-kit uses one transaction for all migrations: run this file by hand first.');
      }
    }
    if (format === 'atlas') {
      header.push('', 'Run "atlas migrate hash" after adding this file.');
    }
    const text = step.statements.length
      ? (toolTransaction ? renderBody(step.statements) : wrapped(step))
      : '-- Nothing to change.';
    const up = `${sqlComment(header)}\n\n${
      format === 'drizzle'
        ? step.statements.map((s) => (isSetting(s) ? s.sql : renderStatement(s))).join('\n--> statement-breakpoint\n')
        : text
    }\n`;
    // The last step takes the whole way back; the earlier ones have nothing left to undo.
    const down = last
      ? `${downHeader}\n\n${downBody}\n`
      : `-- The down migration of step ${steps.length} undoes this step too.\nSELECT 1;\n`;

    switch (format) {
      case 'flyway':
        files.push({ path: `db/migration/V${version}__${name}.sql`, content: up });
        if (!step.transaction) {
          extras.push({ path: `db/migration/V${version}__${name}.sql.conf`, content: 'executeInTransaction=false\n' });
        }
        extras.push({ path: `db/migration/U${version}__${name}.sql`, content: down });
        break;
      case 'prisma':
        files.push({ path: `prisma/migrations/${version}_${name}/migration.sql`, content: up });
        if (last) {
          extras.push({ path: `prisma/migrations/${version}_${name}/down.sql`, content: down });
        }
        break;
      case 'drizzle':
        files.push({ path: `drizzle/${version}_${name}.sql`, content: up });
        if (last) {
          extras.push({ path: `drizzle/down/${version}_${name}.sql`, content: down });
        }
        break;
      case 'atlas':
        files.push({
          path: `migrations/${version}_${name}.sql`,
          content: step.transaction ? up : `-- atlas:txmode none\n\n${up}`,
        });
        if (last) {
          extras.push({ path: `migrations_down/${version}_${name}.sql`, content: down });
        }
        break;
      default: {
        const directory = input.directory ?? 'migrations';
        files.push({ path: `${directory}/${version}_${name}.up.sql`, content: up });
        extras.push({ path: `${directory}/${version}_${name}.down.sql`, content: down });
      }
    }
  });
  // The step with the transaction is the one to read first.
  const main = Math.max(0, steps.findIndex((s) => s.transaction));
  return [files[main], ...files.filter((_, i) => i !== main), ...extras];
}

const split = (path: string): [string, string] => {
  const at = path.lastIndexOf('/');
  return [path.slice(0, at + 1), path.slice(at + 1)];
};

/** `from` with `relative` applied, both using `/`. */
function resolveFrom(directory: string, relative: string): string {
  const parts = directory.replace(/\/$/, '').split('/');
  for (const part of relative.split('/')) {
    if (part === '..') {
      parts.pop();
    } else if (part !== '.' && part !== '') {
      parts.push(part);
    }
  }
  return parts.join('/');
}

/**
 * Where each file goes once the user has chosen where the first one is saved:
 * the others keep their place relative to it.
 */
export function relocateFiles(files: MigrationFile[], chosen: string, format: MigrationFormat): MigrationFile[] {
  const [first, ...others] = files;
  const [fromDirectory, fromName] = split(first.path);
  const [toDirectory, toName] = split(chosen);
  const up = fromDirectory.split('/').filter(Boolean);
  return [
    { ...first, path: chosen },
    ...others.map((file) => {
      const to = file.path.split('/');
      let same = 0;
      while (same < up.length && up[same] === to[same]) {
        same++;
      }
      const relative = [...up.slice(same).map(() => '..'), ...to.slice(same)].join('/');
      let path = resolveFrom(toDirectory || './', relative);
      // A renamed plain up file takes its down file along.
      if (format === 'plain' && toName !== fromName) {
        path = `${toDirectory}${toName.replace(/(\.up)?\.sql$/i, '')}.down.sql`;
      }
      return { ...file, path };
    }),
  ];
}
