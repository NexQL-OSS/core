/**
 * Plans a migration from one schema snapshot to another: what to run, in which
 * order, in which step, and how risky each statement is. Pure.
 *
 * `current` is the schema to change and `desired` is the one to reach. Creates
 * follow the `pg_depend` order of `desired`, drops the reverse order of `current`.
 */
import { computeSchemaDiff } from './SchemaDiffEngine';
import { diffObjects, keyOf, objectKey } from './objectDiff';
import { labelStatement, RiskLabel } from './statementLabels';
import { collectTableScript, dropId, Item, migrationSearchPath } from './tableStatements';
import { ident, inComment, literal } from './sqlText';
import type {
  EnumObject,
  FunctionObject,
  IndexSnapshot,
  MaterializedViewObject,
  ObjectDiff,
  SchemaDependency,
  SchemaObject,
  SchemaSnapshot,
  TableDiff,
  TableSnapshot,
  TriggerObject,
  ViewObject,
} from './schemaDiffTypes';

export interface PlanStatement {
  sql: string;
  label: RiskLabel;
  reason?: string;
  /** Set on a destructive statement that is left out until selected. */
  id?: string;
  enabled: boolean;
  /** Set by the down script. */
  dataLoss?: string;
  effect?: { action: 'create' | 'drop' | 'retype'; target: string };
}

export interface MigrationPlan {
  /** Each runs on its own, before the transaction. */
  before: PlanStatement[];
  /** Runs in one transaction. */
  main: PlanStatement[];
  /** Each runs on its own, after the transaction. */
  after: PlanStatement[];
  searchPath: string;
  /** What a reviewer must know: renames, required drops and what is not compared. */
  notes: string[];
  unsupported: string[];
  destructive: { id: string; title: string }[];
}

export interface PlanInput {
  sourceSchema: string;
  targetSchema: string;
  /** The schema to change. */
  current: SchemaSnapshot;
  /** The schema to reach. */
  desired: SchemaSnapshot;
  /** Ids of the destructive statements to include. */
  selected?: ReadonlySet<string>;
  /** Build new indexes of existing tables with CONCURRENTLY, after the transaction. */
  concurrentIndexes?: boolean;
}

export interface PlanResult {
  plan: MigrationPlan;
  /** The snapshot that `current` becomes once the plan has run. */
  applied: SchemaSnapshot;
}

const RANK: Record<string, number> = {
  extension: 0, enum: 1, sequence: 2, function: 3, table: 4, keys: 5, view: 6, matview: 7, trigger: 8, policy: 9,
};

const kindOf = (key: string): string => JSON.parse(key)[0];

/**
 * Keys ordered so that everything a key depends on comes before it. Ties, and
 * cycles, are broken by kind: types first, materialized views last.
 */
export function topologicalOrder(keys: Iterable<string>, edges: Array<{ from: string; to: string }>): string[] {
  const all = [...new Set(keys)];
  const present = new Set(all);
  const waiting = new Map<string, Set<string>>(all.map((k) => [k, new Set<string>()]));
  for (const { from, to } of edges) {
    if (from !== to && present.has(from) && present.has(to)) {
      waiting.get(from)!.add(to);
    }
  }
  const rank = (key: string) => RANK[kindOf(key)] ?? 10;
  const out: string[] = [];
  while (waiting.size > 0) {
    const ready = [...waiting].filter(([, needs]) => needs.size === 0);
    const pool = (ready.length ? ready : [...waiting]).map(([key]) => key);
    const next = pool.sort((a, b) => rank(a) - rank(b) || a.localeCompare(b))[0];
    out.push(next);
    waiting.delete(next);
    for (const needs of waiting.values()) {
      needs.delete(next);
    }
  }
  return out;
}

const withOptions = (options: string[]): string => (options.length ? ` WITH (${options.join(', ')})` : '');

function replaceableView(before: ViewObject, after: ViewObject): boolean {
  return before.columns.every(
    (column, i) => after.columns[i]?.name === column.name && after.columns[i]?.type === column.type,
  );
}

function replaceableFunction(before: FunctionObject, after: FunctionObject): boolean {
  return before.procedure === after.procedure && before.result === after.result
    && before.argNames === after.argNames && after.argDefaults >= before.argDefaults;
}

/** Whether a changed object has to be dropped and created again. */
function needsRebuild(diff: ObjectDiff): boolean {
  if (diff.status !== 'changed') {
    return false;
  }
  const { before, after } = diff;
  switch (diff.kind) {
    case 'view':
      return !replaceableView(before as ViewObject, after as ViewObject);
    case 'function':
      return !replaceableFunction(before as FunctionObject, after as FunctionObject);
    case 'matview': {
      const a = before as MaterializedViewObject;
      const b = after as MaterializedViewObject;
      // Indexes alone can change in place.
      return a.definition !== b.definition || String([...a.options].sort()) !== String([...b.options].sort());
    }
    case 'trigger':
      return (before as TriggerObject).definition !== (after as TriggerObject).definition;
    case 'policy':
      return true;
    default:
      return false;
  }
}

const isSubsequence = (part: string[], whole: string[]): boolean => {
  let i = 0;
  for (const value of whole) {
    if (value === part[i]) {
      i++;
    }
  }
  return i === part.length;
};

/** Kinds that can be dropped and created again without losing anything that is not derived. */
const REBUILDABLE = new Set(['view', 'matview', 'function', 'trigger', 'policy']);

const columnNames = (table: TableSnapshot): string =>
  JSON.stringify(table.columns.map((c) => [c.column_name, c.data_type]).sort());

/** A removed and an added object that look alike may be one renamed object. */
function renameNotes(
  current: SchemaSnapshot,
  desired: SchemaSnapshot,
  tables: TableDiff[],
  objects: ObjectDiff[],
): string[] {
  const notes: string[] = [];
  const say = (what: string, from: string, to: string) => notes.push(
    `Possible rename: ${what} ${inComment(from)} is missing and ${inComment(to)} is new. ` +
      'This script drops and creates. If it is a rename, use ALTER ... RENAME instead to keep the data.',
  );
  const addedTables = tables.filter((t) => t.status === 'added');
  for (const removed of tables.filter((t) => t.status === 'removed')) {
    const shape = columnNames(current.tables.find((t) => t.name === removed.name)!);
    const match = addedTables.find((t) => columnNames(desired.tables.find((d) => d.name === t.name)!) === shape);
    if (match) {
      say('table', removed.name, match.name);
    }
  }
  for (const table of tables.filter((t) => t.status === 'changed')) {
    const added = table.columnDiffs.filter((c) => c.status === 'added');
    for (const removed of table.columnDiffs.filter((c) => c.status === 'removed')) {
      const match = added.find((c) => c.after!.data_type === removed.before!.data_type);
      if (match) {
        say(`column of ${inComment(table.name)}`, removed.name, match.name);
      }
    }
  }
  const body = (object: SchemaObject): string => {
    switch (object.kind) {
      case 'view':
      case 'matview':
        return object.definition;
      case 'enum':
        return JSON.stringify(object.values);
      case 'function':
        return `${object.argTypes} ${object.definition.slice(object.definition.indexOf('\n'))}`;
      default:
        return '';
    }
  };
  for (const removed of objects.filter((o) => o.status === 'removed' && body(o.before!))) {
    const match = objects.find(
      (o) => o.status === 'added' && o.kind === removed.kind && body(o.after!) === body(removed.before!),
    );
    if (match) {
      say(removed.kind, removed.name, match.name);
    }
  }
  return notes;
}

/** A node of the create phase: the statements for one object, or for one table. */
type Nodes = Map<string, PlanStatement[]>;

export function planMigration(input: PlanInput): PlanResult {
  const { sourceSchema, targetSchema, current, desired } = input;
  const selected = input.selected ?? new Set<string>();
  const qualified = (name: string) => `${ident(sourceSchema)}.${ident(name)}`;
  const searchPath = migrationSearchPath(sourceSchema, targetSchema);

  const tableDiffs = computeSchemaDiff(current, desired);
  const objectDiffs = diffObjects(current, desired);
  const objects = new Map(objectDiffs.map((d) => [d.key, d]));
  const enums = new Set(
    [...(current.objects ?? []), ...(desired.objects ?? [])].flatMap((o) => (o.kind === 'enum' ? [o.name] : [])),
  );
  const script = collectTableScript(sourceSchema, targetSchema, tableDiffs, {
    enums, serverVersion: current.serverVersion,
  });

  const newTables = new Set(tableDiffs.filter((t) => t.status === 'added').map((t) => t.name));
  const removedTables = new Set(tableDiffs.filter((t) => t.status === 'removed').map((t) => t.name));
  const before: PlanStatement[] = [];
  const main: PlanStatement[] = [];
  const after: PlanStatement[] = [];
  const notes: string[] = [];
  const unsupported = [...new Set([
    ...(current.unsupported ?? []),
    ...(desired.unsupported ?? []),
    ...tableDiffs.filter((t) => t.unsupported).map((t) => `table ${t.name}: ${t.unsupported}`),
  ])].sort();
  const destructive = new Map<string, string>();
  /** Changes the plan leaves out; each puts the current state back into `applied`. */
  const retained: Array<(applied: SchemaSnapshot) => void> = [];

  const statement = (
    sql: string,
    extra: { removes?: boolean; newTable?: boolean; effect?: PlanStatement['effect'] } = {},
  ): PlanStatement => ({ sql, enabled: true, ...labelStatement(sql, extra), effect: extra.effect });

  /** A destructive statement, commented out until its id is selected. */
  const optional = (sql: string, id: string, title: string, effect?: PlanStatement['effect']): PlanStatement => {
    destructive.set(id, title);
    return { ...statement(sql, { removes: true, effect }), id, enabled: selected.has(id) };
  };

  const fromItem = (item: Item): PlanStatement => {
    const newTable = newTables.has(item.table);
    const target = item.part?.type === 'column'
      ? dropId('column', item.table, item.part.name)
      : dropId('table', item.table, '');
    let effect: PlanStatement['effect'];
    if (/^(--[^\n]*\n)?CREATE TABLE/.test(item.sql) || /ADD COLUMN/.test(item.sql)) {
      effect = { action: 'create', target };
    } else if (/^DROP TABLE|DROP COLUMN/.test(item.sql)) {
      effect = { action: 'drop', target };
    } else if (item.part?.type === 'column' && /^ALTER TABLE[^\n]*\n {2}ALTER COLUMN .* TYPE /.test(item.sql)) {
      effect = { action: 'retype', target };
    }
    if (item.optional) {
      return optional(item.sql, item.optional.id, item.optional.title, effect);
    }
    // A foreign key also locks the table it points at, which may exist already.
    const locksOther = /FOREIGN KEY/.test(item.sql);
    return statement(item.sql, { newTable: newTable && !locksOther, effect });
  };

  // Put back what an unselected statement would have removed.
  const appliedTable = (applied: SchemaSnapshot, name: string) => applied.tables.find((t) => t.name === name);
  const currentTable = new Map(current.tables.map((t) => [t.name, t]));
  for (const table of tableDiffs) {
    const old = currentTable.get(table.name);
    if (table.status === 'removed' && old && !selected.has(dropId('table', table.name, ''))) {
      retained.push((applied) => applied.tables.push(structuredClone(old)));
    }
    if (table.status !== 'changed') {
      continue;
    }
    for (const col of table.columnDiffs) {
      const impossible = [...script.columns].some(
        (i) => i.table === table.name && i.part?.name === col.name && i.sql.startsWith('--'),
      );
      if (col.before && ((col.status === 'removed' && !selected.has(dropId('column', table.name, col.name))) || impossible)) {
        retained.push((applied) => {
          const t = appliedTable(applied, table.name)!;
          t.columns = [...t.columns.filter((c) => c.column_name !== col.name), structuredClone(col.before!)];
        });
      }
    }
    for (const item of [...script.dropForeignKeys, ...script.dropOthers]) {
      if (item.table !== table.name || !item.optional || selected.has(item.optional.id)) {
        continue;
      }
      const { type, name } = item.part!;
      retained.push((applied) => {
        const t = appliedTable(applied, table.name)!;
        if (type === 'constraint') {
          t.constraints.push(...old!.constraints.filter((c) => c.name === name));
        } else {
          t.indexes.push(...old!.indexes.filter((i) => i.name === name));
        }
      });
    }
  }

  // ----- Enum values: each new one is added on its own, before the transaction.
  const unchangeable = new Set<string>();
  for (const diff of objectDiffs.filter((d) => d.kind === 'enum' && d.status === 'changed')) {
    const from = (diff.before as EnumObject).values;
    const to = (diff.after as EnumObject).values;
    if (!isSubsequence(from, to)) {
      unchangeable.add(diff.key);
      unsupported.push(
        `enum ${diff.name}: removing, renaming or reordering values is not supported ` +
          `(now ${from.map(literal).join(', ')}; wanted ${to.map(literal).join(', ')})`,
      );
      retained.push((applied) => {
        applied.objects = applied.objects!.map((o) => (keyOf(o) === diff.key ? structuredClone(diff.before!) : o));
      });
      continue;
    }
    const known = new Set(from);
    to.forEach((value, i) => {
      if (known.has(value)) {
        return;
      }
      const position = i > 0 ? ` AFTER ${literal(to[i - 1])}` : from.length ? ` BEFORE ${literal(from[0])}` : '';
      before.push(statement(
        `ALTER TYPE ${qualified((diff.after as EnumObject).name)} ADD VALUE IF NOT EXISTS ${literal(value)}${position};`,
      ));
    });
  }

  // ----- Which objects must be dropped before the schema changes.
  const dependencies = current.dependencies ?? [];
  const changed = new Set<string>();
  const touched = (table: string, part: string) => changed.add(`${objectKey('table', table)}\0${part}`);
  for (const table of tableDiffs.filter((t) => t.status === 'changed')) {
    for (const col of table.columnDiffs) {
      const retyped = col.status === 'changed'
        && (col.before!.data_type !== col.after!.data_type || col.before!.collation !== col.after!.collation);
      if (retyped || (col.status === 'removed' && selected.has(dropId('column', table.name, col.name)))) {
        touched(table.name, col.name);
      }
    }
  }
  for (const item of [...script.dropForeignKeys, ...script.dropOthers]) {
    if (item.part?.type === 'constraint' && (!item.optional || selected.has(item.optional.id))) {
      touched(item.table, `#${item.part.name}`);
    }
  }

  const drop = new Set<string>();
  const onRemovedTable = (d: ObjectDiff) => d.table !== undefined && removedTables.has(d.table);
  /** Names that a new table, view or sequence takes. */
  const relationNames = new Set([
    ...newTables,
    ...objectDiffs.filter((d) => d.status === 'added' && ['view', 'matview', 'sequence'].includes(d.kind)).map((d) => d.name),
  ]);
  for (const diff of objectDiffs) {
    const earlyRemoval = diff.status === 'removed' && ['view', 'matview', 'trigger', 'policy'].includes(diff.kind)
      && !onRemovedTable(diff);
    if (needsRebuild(diff) || earlyRemoval) {
      drop.add(diff.key);
    }
  }
  const droppedTables = new Set(
    [...removedTables].filter((t) => selected.has(dropId('table', t, ''))).map((t) => objectKey('table', t)),
  );
  const forced = new Set<string>();
  for (let grew = true; grew;) {
    grew = false;
    for (const dep of dependencies) {
      const dependent = objects.get(dep.from);
      if (!dependent || !REBUILDABLE.has(dependent.kind) || onRemovedTable(dependent) || forced.has(dep.from)) {
        continue;
      }
      if (drop.has(dep.to) || (dep.column !== undefined && changed.has(`${dep.to}\0${dep.column}`))
        || (droppedTables.has(dep.to) && dependent.status !== 'removed')) {
        forced.add(dep.from);
        drop.add(dep.from);
        grew = true;
      }
    }
  }
  // Things of a table cannot keep a function that has to be dropped.
  for (const dep of dependencies) {
    if (drop.has(dep.to) && kindOf(dep.from) === 'table' && objects.get(dep.to)?.kind === 'function') {
      notes.push(
        `Table ${inComment(JSON.parse(dep.from)[1])} uses function ${inComment(objects.get(dep.to)!.name)}, which has to be dropped ` +
          'and created again. NexQL does not rewrite the column default, constraint or index: change it by hand first.',
      );
    }
  }

  const retainObject = (object: SchemaObject) =>
    retained.push((applied) => (applied.objects ??= []).push(structuredClone(object)));

  const dropSql = (object: SchemaObject): string => {
    switch (object.kind) {
      case 'view':
        return `DROP VIEW ${qualified(object.name)};`;
      case 'matview':
        return `DROP MATERIALIZED VIEW ${qualified(object.name)};`;
      case 'function':
        return `DROP ${object.procedure ? 'PROCEDURE' : 'FUNCTION'} ${qualified(object.name)}(${object.argTypes});`;
      case 'trigger':
        return `DROP TRIGGER ${ident(object.name)} ON ${qualified(object.table)};`;
      case 'policy':
        return `DROP POLICY ${ident(object.name)} ON ${qualified(object.table)};`;
      case 'sequence':
        return `DROP SEQUENCE ${qualified(object.name)};`;
      case 'enum':
        return `DROP TYPE ${qualified(object.name)};`;
      case 'extension':
        return `DROP EXTENSION ${ident(object.name)};`;
    }
  };

  const removal = (diff: ObjectDiff): PlanStatement => {
    const object = diff.before!;
    const id = dropId('object', diff.key);
    if (!selected.has(id)) {
      retainObject(object);
    }
    const effect = object.kind === 'sequence' || object.kind === 'matview'
      ? { action: 'drop' as const, target: id }
      : undefined;
    return optional(dropSql(object), id, `Drop ${diff.kind} ${diff.name}`, effect);
  };

  // ----- Early drops: dependents first.
  const early: PlanStatement[] = [];
  for (const key of topologicalOrder(drop, dependencies).reverse()) {
    const diff = objects.get(key)!;
    if (diff.status === 'removed') {
      early.push(removal(diff));
      if (forced.has(key)) {
        notes.push(
          `Another change needs ${diff.kind} ${inComment(diff.name)} to be dropped. Select its drop, or the script fails and rolls back.`,
        );
      }
    } else {
      early.push(statement(dropSql(diff.before!)));
    }
  }

  // ----- Creates and changes, in dependency order.
  const nodes: Nodes = new Map();
  const node = (key: string): PlanStatement[] => {
    if (!nodes.has(key)) {
      nodes.set(key, []);
    }
    return nodes.get(key)!;
  };
  const tableNode = (name: string) => node(objectKey('table', name));
  const keysNode = (name: string) => node(objectKey('keys' as never, name));
  for (const table of desired.tables) {
    tableNode(table.name);
    keysNode(table.name);
  }
  script.tables.forEach((i) => tableNode(i.table).push(fromItem(i)));
  script.columns.forEach((i) => tableNode(i.table).push(fromItem(i)));
  [...script.keys, ...script.checks].forEach((i) => keysNode(i.table).push(fromItem(i)));
  const concurrently = (items: Item[]) => {
    for (const item of items) {
      if (input.concurrentIndexes && item.concurrentSql) {
        after.push(statement(item.concurrentSql));
      } else {
        keysNode(item.table).push(fromItem(item));
      }
    }
  };
  concurrently(script.indexes);

  const owners: PlanStatement[] = [];
  const triggers: PlanStatement[] = [];
  const policies: PlanStatement[] = [];

  const createIndex = (on: string, index: IndexSnapshot, how: string) =>
    `CREATE ${index.is_unique ? 'UNIQUE ' : ''}INDEX ${how}${ident(index.name)} ON ${qualified(on)} ${index.definition};`;

  const create = (object: SchemaObject, replace: boolean): PlanStatement[] => {
    switch (object.kind) {
      case 'extension':
        return [statement(
          `CREATE EXTENSION IF NOT EXISTS ${ident(object.name)}` +
            `${object.schema === 'pg_catalog' ? '' : ` WITH SCHEMA ${ident(object.schema ?? sourceSchema)}`};`,
        )];
      case 'enum':
        return [statement(`CREATE TYPE ${qualified(object.name)} AS ENUM (${object.values.map(literal).join(', ')});`)];
      case 'sequence':
        return [statement(
          `CREATE SEQUENCE ${qualified(object.name)} AS ${object.data_type} ${object.options.join(' ')};`,
          { effect: { action: 'create', target: dropId('object', keyOf(object)) } },
        )];
      case 'function':
        return [statement(`${object.definition.replace(
          /^(CREATE OR REPLACE (?:FUNCTION|PROCEDURE) )/,
          (head) => `${head}${ident(sourceSchema)}.`,
        )};`)];
      case 'view':
        return [statement(
          `CREATE ${replace ? 'OR REPLACE ' : ''}VIEW ${qualified(object.name)}${withOptions(object.options)} AS\n${object.definition};`,
        )];
      case 'matview': {
        const id = dropId('object', keyOf(object));
        return [
          statement(
            `CREATE MATERIALIZED VIEW ${qualified(object.name)}${withOptions(object.options)} AS\n${object.definition};`,
            { effect: { action: 'create', target: id } },
          ),
          ...object.indexes.map((index) => statement(createIndex(object.name, index, ''), { newTable: true })),
        ];
      }
      case 'trigger': {
        const out = [statement(`${object.definition};`, { newTable: newTables.has(object.table) })];
        if (object.enabled !== 'O') {
          out.push(statement(triggerState(object), { newTable: newTables.has(object.table) }));
        }
        return out;
      }
      case 'policy': {
        const roles = object.roles.length ? object.roles.map(ident).join(', ') : 'PUBLIC';
        return [statement(
          `CREATE POLICY ${ident(object.name)} ON ${qualified(object.table)}\n  AS ${object.permissive ? 'PERMISSIVE' : 'RESTRICTIVE'}` +
            ` FOR ${object.command} TO ${roles}` +
            `${object.using === null ? '' : `\n  USING (${object.using})`}` +
            `${object.check === null ? '' : `\n  WITH CHECK (${object.check})`};`,
          { newTable: newTables.has(object.table) },
        )];
      }
    }
  };
  function triggerState(trigger: TriggerObject): string {
    const state = { O: 'ENABLE', D: 'DISABLE', R: 'ENABLE REPLICA', A: 'ENABLE ALWAYS' }[trigger.enabled];
    return `ALTER TABLE ${qualified(trigger.table)} ${state} TRIGGER ${ident(trigger.name)};`;
  }

  const ownedBy = (sequence: SchemaObject & { kind: 'sequence' }) => statement(
    `ALTER SEQUENCE ${qualified(sequence.name)} OWNED BY ` +
      `${sequence.ownedBy ? `${qualified(sequence.ownedBy.table)}.${ident(sequence.ownedBy.column)}` : 'NONE'};`,
  );

  const extensionVersions: string[] = [];
  for (const diff of objectDiffs) {
    const { before: old, after: wanted } = diff;
    if (old?.kind === 'extension' && wanted?.kind === 'extension' && old.version !== wanted.version) {
      extensionVersions.push(`extension ${old.name}: version ${old.version} is not changed to ${wanted.version}`);
    }
    if (!wanted) {
      continue;
    }
    const rebuilt = drop.has(diff.key);
    if (diff.status === 'unchanged' && !rebuilt) {
      nodes.set(diff.key, nodes.get(diff.key) ?? []);
      continue;
    }
    const out = node(diff.key);
    if (wanted.kind === 'trigger') {
      if (diff.status === 'added' || rebuilt) {
        triggers.push(...create(wanted, false));
      } else {
        triggers.push(statement(triggerState(wanted)));
      }
    } else if (wanted.kind === 'policy') {
      policies.push(...create(wanted, false));
    } else if (wanted.kind === 'enum') {
      if (diff.status === 'added') {
        out.push(...create(wanted, false));
      }
    } else if (wanted.kind === 'sequence') {
      const sequence = old as typeof wanted | undefined;
      if (!sequence) {
        out.push(...create(wanted, false));
        if (wanted.ownedBy) {
          owners.push(ownedBy(wanted));
        }
      } else {
        if (sequence.data_type !== wanted.data_type || String(sequence.options) !== String(wanted.options)) {
          out.push(statement(`ALTER SEQUENCE ${qualified(wanted.name)} AS ${wanted.data_type} ${wanted.options.join(' ')};`));
        }
        if (JSON.stringify(sequence.ownedBy) !== JSON.stringify(wanted.ownedBy)) {
          owners.push(ownedBy(wanted));
        }
      }
    } else if (wanted.kind === 'matview' && diff.status === 'changed' && !rebuilt) {
      const had = (old as MaterializedViewObject).indexes;
      const same = (a: IndexSnapshot, b: IndexSnapshot) =>
        a.name === b.name && a.definition === b.definition && a.is_unique === b.is_unique;
      for (const index of had.filter((i) => !wanted.indexes.some((w) => same(i, w)))) {
        const sql = `DROP INDEX ${qualified(index.name)};`;
        if (wanted.indexes.some((w) => w.name === index.name)) {
          out.push(statement(sql));
          continue;
        }
        const id = dropId('index', wanted.name, index.name);
        out.push(optional(sql, id, `Drop index ${index.name} of ${wanted.name}`));
        if (!selected.has(id)) {
          retained.push((applied) => {
            const matview = applied.objects!.find((o) => keyOf(o) === diff.key) as MaterializedViewObject;
            matview.indexes = [...matview.indexes, structuredClone(index)];
          });
        }
      }
      for (const index of wanted.indexes.filter((w) => !had.some((i) => same(i, w)))) {
        if (input.concurrentIndexes && !index.is_unique && !index.needsPath) {
          after.push(statement(createIndex(wanted.name, index, 'CONCURRENTLY ')));
        } else {
          out.push(statement(createIndex(wanted.name, index, '')));
        }
      }
    } else if (wanted.kind !== 'extension' || diff.status === 'added') {
      out.push(...create(wanted, diff.status === 'changed' && !rebuilt));
    }
  }
  unsupported.push(...extensionVersions);

  // Objects that need a partitioned table which this script cannot create.
  const missingPartitioned = new Set(
    (desired.partitionedTables ?? [])
      .filter((p) => !(current.partitionedTables ?? []).some((c) => c.name === p.name))
      .map((p) => objectKey('partitioned', p.name)),
  );
  for (const dep of desired.dependencies ?? []) {
    if (missingPartitioned.has(dep.to) && nodes.get(dep.from)?.length) {
      const [kind, ...name] = JSON.parse(dep.from) as string[];
      unsupported.push(`${kind} ${name.join('.')}: needs the partitioned table ${JSON.parse(dep.to)[1]}`);
      nodes.set(dep.from, []);
      retained.push((applied) => {
        applied.objects = applied.objects?.filter((o) => keyOf(o) !== dep.from);
        applied.tables = applied.tables.filter((t) => objectKey('table', t.name) !== dep.from);
      });
    }
  }

  // A view may rely on a key, e.g. to group by it, so it follows the keys too.
  const createEdges: SchemaDependency[] = [...(desired.dependencies ?? [])];
  for (const dep of desired.dependencies ?? []) {
    if (kindOf(dep.to) === 'table' && kindOf(dep.from) !== 'table') {
      createEdges.push({ from: dep.from, to: objectKey('keys' as never, JSON.parse(dep.to)[1]) });
    }
  }
  for (const table of desired.tables) {
    createEdges.push({ from: objectKey('keys' as never, table.name), to: objectKey('table', table.name) });
  }
  // A sequence that a column owns still has to exist before the column default.
  const ordered = topologicalOrder(
    nodes.keys(),
    createEdges.filter((e) => !(kindOf(e.from) === 'sequence' && kindOf(e.to) === 'table')),
  );
  // Snapshots without objects list their sequences with the columns.
  const columnSequences = desired.objects === undefined;

  // ----- Row level security. Turning it off is destructive: it opens the rows.
  const security: PlanStatement[] = [];
  for (const table of desired.tables) {
    const old = currentTable.get(table.name);
    if ((!old && !newTables.has(table.name)) || (current.partitionedTables ?? []).some((p) => p.name === table.name)) {
      continue;
    }
    const flags = [
      ['rowSecurity', 'ENABLE ROW LEVEL SECURITY', 'DISABLE ROW LEVEL SECURITY', 'Disable row level security'],
      ['forceRowSecurity', 'FORCE ROW LEVEL SECURITY', 'NO FORCE ROW LEVEL SECURITY', 'Stop forcing row level security'],
    ] as const;
    for (const [flag, on, off, title] of flags) {
      if (!!table[flag] === !!old?.[flag]) {
        continue;
      }
      const sql = `ALTER TABLE ${qualified(table.name)} ${table[flag] ? on : off};`;
      if (table[flag]) {
        security.push(statement(sql, { newTable: newTables.has(table.name) }));
      } else {
        const id = dropId('security', table.name, flag);
        security.push(optional(sql, id, `${title} of ${table.name}`));
        if (!selected.has(id)) {
          retained.push((applied) => { appliedTable(applied, table.name)![flag] = true; });
        }
      }
    }
  }

  // ----- Removals that hold data or that other objects may still use: last, dependents first.
  const late: PlanStatement[] = [];
  const sequenceGoesWithOwner = (d: ObjectDiff) => d.before?.kind === 'sequence' && !!d.before.ownedBy && (
    removedTables.has(d.before.ownedBy.table)
    || tableDiffs.some((t) => t.name === (d.before as { ownedBy: { table: string } }).ownedBy.table
      && t.columnDiffs.some((c) => c.status === 'removed' && c.name === (d.before as { ownedBy: { column: string } }).ownedBy.column))
  );
  const dropTableItems = new Map(script.dropTables.map((i) => [objectKey('table', i.table), i]));
  const removedObjects = objectDiffs.filter(
    (d) => d.status === 'removed' && ['function', 'sequence', 'enum', 'extension'].includes(d.kind)
      && !drop.has(d.key) && !sequenceGoesWithOwner(d),
  );
  // What belongs to a dropped table goes with it; what stays with a kept table stays.
  for (const diff of objectDiffs.filter((d) => d.status === 'removed' && !drop.has(d.key))) {
    const owner = diff.before!.kind === 'sequence' ? diff.before!.ownedBy?.table : diff.table;
    if (owner !== undefined && (diff.table !== undefined || sequenceGoesWithOwner(diff)) && removedTables.has(owner)
      && !selected.has(dropId('table', owner, ''))) {
      retainObject(diff.before!);
    } else if (diff.before!.kind === 'sequence' && sequenceGoesWithOwner(diff) && !removedTables.has(owner!)
      && !selected.has(dropId('column', owner!, diff.before!.ownedBy!.column))) {
      retainObject(diff.before!);
    }
  }
  // A new view or sequence takes the name of a dropped table: that table goes first.
  for (const name of [...removedTables].filter((t) => relationNames.has(t))) {
    early.push(fromItem(dropTableItems.get(objectKey('table', name))!));
    dropTableItems.delete(objectKey('table', name));
    if (!selected.has(dropId('table', name, ''))) {
      notes.push(`${inComment(name)} is a table now and something else afterwards. Select its drop, or the script fails and rolls back.`);
    }
  }
  const lateKeys = [...dropTableItems.keys(), ...removedObjects.map((d) => d.key)];
  for (const item of script.dropColumns) {
    late.push(fromItem(item));
  }
  for (const key of topologicalOrder(lateKeys, dependencies.filter((d) => kindOf(d.from) !== 'sequence')).reverse()) {
    const item = dropTableItems.get(key);
    late.push(item ? fromItem(item) : removal(objects.get(key)!));
  }
  notes.push(...renameNotes(current, desired, tableDiffs, objectDiffs));
  if (early.some((s) => s.enabled && /^DROP (VIEW|MATERIALIZED|FUNCTION|PROCEDURE)/.test(s.sql))) {
    notes.push('Views and functions that are dropped and created again lose their privileges and comments: grant them again.');
  }

  // Views and the like go first: they may rely on the keys that are dropped next.
  main.push(...early, ...script.dropForeignKeys.map(fromItem), ...script.dropOthers.map(fromItem));
  if (columnSequences) {
    main.push(...[...script.sequences.values()].map((sql) => statement(sql)));
    owners.push(...script.owners.map((sql) => statement(sql)));
  }
  for (const key of ordered) {
    main.push(...nodes.get(key)!);
  }
  main.push(...owners, ...script.foreignKeys.map(fromItem), ...triggers, ...policies, ...security, ...late);

  const applied = structuredClone(desired);
  applied.serverVersion = current.serverVersion;
  retained.forEach((restore) => restore(applied));
  applied.dependencies = [...(desired.dependencies ?? []), ...dependencies];

  return {
    plan: {
      before,
      main,
      after,
      searchPath,
      notes: [...new Set(notes)],
      unsupported,
      destructive: [...destructive].map(([id, title]) => ({ id, title })),
    },
    applied,
  };
}

export interface Migration {
  up: MigrationPlan;
  down: MigrationPlan;
}

/**
 * The up plan and the plan that takes its result back to `current`. Statements
 * of the down plan that cannot bring data back, or that lose it, are marked.
 */
export function planUpAndDown(
  input: PlanInput & { selectDownDestructive?: boolean },
): Migration {
  const up = planMigration(input);
  const reverse = {
    sourceSchema: input.sourceSchema,
    targetSchema: input.sourceSchema,
    current: up.applied,
    desired: input.current,
  };
  let down = planMigration(reverse).plan;
  if (input.selectDownDestructive) {
    down = planMigration({ ...reverse, selected: new Set(down.destructive.map((d) => d.id)) }).plan;
  }
  const upDropped = new Set(up.plan.main.filter((s) => s.enabled && s.effect?.action === 'drop').map((s) => s.effect!.target));
  for (const statement of [...down.before, ...down.main, ...down.after]) {
    const effect = statement.effect;
    if (effect?.action === 'create' && upDropped.has(effect.target)) {
      statement.dataLoss = 'The structure comes back. The data that the up script dropped does not.';
    } else if (effect?.action === 'drop') {
      statement.dataLoss = 'Data written since the up script ran is lost.';
    } else if (effect?.action === 'retype') {
      statement.dataLoss = 'Values that were converted by the up script may not convert back exactly.';
    }
  }
  // The down script goes back to the schema as it was, so its search path is the same as the up script's.
  down.searchPath = up.plan.searchPath;
  return { up: up.plan, down };
}
