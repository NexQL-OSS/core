/**
 * Table statements of Schema Diff, grouped by kind so the planner can order
 * them among views, functions and the other objects.
 */
import type {
  ColumnSnapshot,
  ConstraintDiff,
  IndexSnapshot,
  TableDiff,
} from './schemaDiffTypes';
import { commented, ident, inComment } from './sqlText';

const IDENTITY = { a: 'ALWAYS', d: 'BY DEFAULT' } as const;

function columnDefinition(column: ColumnSnapshot): string {
  let sql = `${ident(column.column_name)} ${column.data_type}`;
  if (column.collation) {
    sql += ` COLLATE ${column.collation}`;
  }
  if (column.generated) {
    sql += ` GENERATED ALWAYS AS (${column.generation_expression}) ${column.generated === 'v' ? 'VIRTUAL' : 'STORED'}`;
  }
  if (column.identity) {
    const options = column.identity_options?.length ? ` (${column.identity_options.join(' ')})` : '';
    sql += ` GENERATED ${IDENTITY[column.identity]} AS IDENTITY${options}`;
  }
  if (column.not_null) {
    sql += ' NOT NULL';
  }
  if (column.default_value) {
    sql += ` DEFAULT ${column.default_value}`;
  }
  return sql;
}

export interface Item {
  sql: string;
  /** A statement that loses something and is left out until selected. */
  optional?: { id: string; title: string };
  table: string;
  /** Column, constraint or index the statement is about. */
  part?: { type: 'column' | 'constraint' | 'index'; name: string };
  /** Index that can be built after the transaction with CONCURRENTLY. */
  concurrentSql?: string;
}

/** Statements of the script, grouped so that each group only needs the ones before it. */
export interface TableScript {
  notes: string[];
  dropForeignKeys: Item[];
  dropOthers: Item[];
  sequences: Map<string, string>;
  tables: Item[];
  columns: Item[];
  owners: string[];
  keys: Item[];
  checks: Item[];
  indexes: Item[];
  foreignKeys: Item[];
  dropColumns: Item[];
  dropTables: Item[];
}

export interface TableScriptOptions {
  /** Names of enum types of either schema: changing a column from or to one needs a cast. */
  enums?: Set<string>;
  serverVersion?: number;
}

function addSequences(script: TableScript, schema: string, table: string, column: ColumnSnapshot): void {
  for (const sequence of column.sequences ?? []) {
    const name = `${ident(schema)}.${ident(sequence.name)}`;
    script.sequences.set(
      sequence.name,
      `CREATE SEQUENCE IF NOT EXISTS ${name} AS ${sequence.data_type} ${sequence.options.join(' ')};`,
    );
    if (sequence.owned) {
      script.owners.push(`ALTER SEQUENCE ${name} OWNED BY ${ident(schema)}.${ident(table)}.${ident(column.column_name)};`);
    }
  }
}

function changeColumn(
  script: TableScript,
  schema: string,
  table: TableDiff,
  before: ColumnSnapshot,
  after: ColumnSnapshot,
  options: TableScriptOptions,
): void {
  const alter = `ALTER TABLE ${ident(schema)}.${ident(table.name)}\n  ALTER COLUMN ${ident(after.column_name)}`;
  const item = (sql: string): Item => ({ sql, table: table.name, part: { type: 'column', name: after.column_name } });
  const push = (action: string) => script.columns.push(item(`${alter} ${action};`));
  const version = table.serverVersion ?? options.serverVersion ?? 0;

  if ((before.generated || '') !== (after.generated || '')) {
    if (before.generated === 's' && !after.generated && version >= 130000) {
      push('DROP EXPRESSION');
    } else {
      script.columns.push(item(
        `-- Column ${inComment(table.name)}.${inComment(after.column_name)} changes between generated and plain (or stored and virtual).\n` +
          `-- PostgreSQL cannot do this in place: drop the column and add it as ${inComment(columnDefinition(after))}`,
      ));
      return;
    }
  }
  const identityChanged = (before.identity || '') !== (after.identity || '');
  const defaultChanged = (before.default_value || '') !== (after.default_value || '');
  if (before.identity && !after.identity) {
    push('DROP IDENTITY');
  }
  if (defaultChanged && !after.default_value) {
    push('DROP DEFAULT');
  }
  const typeChanged = before.data_type !== after.data_type || (before.collation || '') !== (after.collation || '');
  // Neither the values nor the default convert to or from an enum on their own.
  const isEnum = (type: string) => !!options.enums?.has(type.replace(/\[\]$/, '').replace(/^"|"$/g, ''));
  const enumCast = typeChanged && (isEnum(before.data_type) || isEnum(after.data_type));
  const resetDefault = enumCast && !!before.default_value && !!after.default_value;
  if (resetDefault) {
    push('DROP DEFAULT');
  }
  if (typeChanged) {
    const using = enumCast ? ` USING ${ident(after.column_name)}::text::${after.data_type}` : '';
    push(`TYPE ${after.data_type}${after.collation ? ` COLLATE ${after.collation}` : ''}${using}`);
  }
  if (before.not_null !== after.not_null) {
    push(`${after.not_null ? 'SET' : 'DROP'} NOT NULL`);
  }
  if ((defaultChanged || resetDefault) && after.default_value) {
    addSequences(script, schema, table.name, after);
    push(`SET DEFAULT ${after.default_value}`);
  }
  if (after.identity && !before.identity) {
    const options = after.identity_options?.length ? ` (${after.identity_options.join(' ')})` : '';
    push(`ADD GENERATED ${IDENTITY[after.identity]} AS IDENTITY${options}`);
  } else if (after.identity) {
    if (identityChanged) {
      push(`SET GENERATED ${IDENTITY[after.identity]}`);
    }
    if (String(before.identity_options || '') !== String(after.identity_options || '')) {
      push((after.identity_options ?? []).map((option) => `SET ${option}`).join(' '));
    }
  }
  if (before.generated && after.generated && before.generated === after.generated
    && before.generation_expression !== after.generation_expression) {
    if (version >= 170000) {
      push(`SET EXPRESSION AS (${after.generation_expression})`);
    } else {
      script.columns.push(item(
        `-- The expression of generated column ${inComment(table.name)}.${inComment(after.column_name)} differs.\n` +
          `-- Before PostgreSQL 17 it cannot be changed in place: drop the column and add it as ${inComment(columnDefinition(after))}`,
      ));
    }
  }
}

/** Keys and indexes that are dropped to be rebuilt, or to make room for their replacement. */
function replacedNames(table: TableDiff): Set<string> {
  const added = [...table.constraintDiffs, ...table.indexDiffs].filter((d) => d.status === 'added');
  const addsPrimaryKey = table.constraintDiffs.some((d) => d.status === 'added' && d.after?.type === 'PRIMARY KEY');
  const names = new Set<string>();
  for (const diff of [...table.constraintDiffs, ...table.indexDiffs]) {
    if (diff.status === 'changed') {
      names.add(diff.name);
    } else if (diff.status === 'removed' && added.some((a) => a.name === diff.name)) {
      names.add(diff.name);
    }
  }
  for (const diff of table.constraintDiffs) {
    if (diff.status === 'removed' && addsPrimaryKey && diff.before?.type === 'PRIMARY KEY') {
      names.add(diff.name);
    }
  }
  return names;
}

/** Id of an optional statement, stable across runs. */
export const dropId = (...parts: string[]): string => JSON.stringify(['drop', ...parts]);

/**
 * Statements for the table differences (source = current, target = desired),
 * in groups. Drops that lose something are marked optional.
 */
export function collectTableScript(
  sourceSchema: string,
  targetSchema: string,
  diffs: TableDiff[],
  options: TableScriptOptions = {},
): TableScript {
  const script: TableScript = {
    notes: [], dropForeignKeys: [], dropOthers: [], sequences: new Map(), tables: [], columns: [],
    owners: [], keys: [], checks: [], indexes: [], foreignKeys: [], dropColumns: [], dropTables: [],
  };
  const qualified = (name: string) => `${ident(sourceSchema)}.${ident(name)}`;
  const replaced = new Map(diffs.map((t) => [t.name, t.status === 'changed' ? replacedNames(t) : new Set<string>()]));
  const isReplaced = (table?: string, name?: string) => !!table && !!name && !!replaced.get(table)?.has(name);
  const optional = (type: string, table: string, name: string, title: string) =>
    ({ id: dropId(type, table, name), title });

  const addConstraint = (table: string, name: string, constraint: NonNullable<ConstraintDiff['after']>) => {
    const sql = `ALTER TABLE ${qualified(table)}\n  ADD CONSTRAINT ${ident(name)} ${constraint.definition};`;
    const item: Item = { sql, table, part: { type: 'constraint', name } };
    if (constraint.type === 'FOREIGN KEY') {
      if (constraint.references?.partitioned) {
        item.sql = `-- Not applied: references a partitioned table.\n${commented(sql)}`;
      }
      script.foreignKeys.push(item);
    } else {
      (constraint.type === 'CHECK' ? script.checks : script.keys).push(item);
    }
  };
  const addIndex = (table: string, index: IndexSnapshot, isNew: boolean) => {
    const create = (how: string) =>
      `CREATE ${index.is_unique ? 'UNIQUE ' : ''}INDEX ${how}${ident(index.name)} ON ${qualified(table)} ${index.definition};`;
    script.indexes.push({
      sql: create(''),
      table,
      part: { type: 'index', name: index.name },
      // Uniqueness may be needed by a foreign key of this script, and a definition
      // that names objects of the schema needs the search path of the transaction.
      concurrentSql: isNew || index.is_unique || index.needsPath ? undefined : create('CONCURRENTLY '),
    });
  };

  for (const table of diffs) {
    if (table.unsupported) {
      script.notes.push(`-- Not compared: ${inComment(ident(table.name))} is a ${inComment(table.unsupported)}`);
      continue;
    }

    if (table.status === 'added') {
      const columns = table.columnDiffs.flatMap((c) => (c.after ? [c.after] : []));
      columns.forEach((column) => addSequences(script, sourceSchema, table.name, column));
      script.tables.push({
        table: table.name,
        sql: `-- Table added in ${inComment(targetSchema)}\nCREATE TABLE ${qualified(table.name)} (\n` +
          `${columns.map((c) => `  ${columnDefinition(c)}`).join(',\n')}\n);`,
      });
      table.constraintDiffs.forEach((c) => c.after && addConstraint(table.name, c.name, c.after));
      table.indexDiffs.forEach((i) => i.after && addIndex(table.name, i.after, true));
      continue;
    }

    // Foreign keys go first: their own change, or the change of the key they depend on.
    for (const con of table.constraintDiffs) {
      const before = con.before;
      if (!before || before.type !== 'FOREIGN KEY') {
        continue;
      }
      const item: Item = {
        sql: `ALTER TABLE ${qualified(table.name)}\n  DROP CONSTRAINT ${ident(con.name)};`,
        table: table.name,
        part: { type: 'constraint', name: con.name },
      };
      if (table.status === 'removed') {
        // Goes with the table: two dropped tables may reference each other.
        item.optional = optional('table', table.name, '', `Drop table ${table.name} and its data`);
        script.dropForeignKeys.push(item);
        continue;
      }
      const keyRebuilt = isReplaced(before.references?.table, before.references?.index);
      if (con.status === 'changed' || keyRebuilt || isReplaced(table.name, con.name)) {
        script.dropForeignKeys.push(item);
        // A changed key is added again with its new definition further down.
        if (con.status === 'unchanged' && con.after) {
          addConstraint(table.name, con.name, con.after);
        }
      } else if (con.status === 'removed') {
        item.optional = optional('constraint', table.name, con.name, `Drop constraint ${con.name} of ${table.name}`);
        script.dropForeignKeys.push(item);
      }
    }

    if (table.status === 'removed') {
      script.dropTables.push({
        table: table.name,
        sql: `DROP TABLE ${qualified(table.name)};`,
        optional: optional('table', table.name, '', `Drop table ${table.name} and its data`),
      });
      continue;
    }

    for (const col of table.columnDiffs) {
      if (col.status === 'added' && col.after) {
        addSequences(script, sourceSchema, table.name, col.after);
        script.columns.push({
          sql: `ALTER TABLE ${qualified(table.name)}\n  ADD COLUMN ${columnDefinition(col.after)};`,
          table: table.name,
          part: { type: 'column', name: col.name },
        });
      } else if (col.status === 'removed') {
        script.dropColumns.push({
          sql: `ALTER TABLE ${qualified(table.name)}\n  DROP COLUMN ${ident(col.name)};`,
          table: table.name,
          part: { type: 'column', name: col.name },
          optional: optional('column', table.name, col.name, `Drop column ${table.name}.${col.name} and its data`),
        });
      } else if (col.status === 'changed' && col.before && col.after) {
        changeColumn(script, sourceSchema, table, col.before, col.after, options);
      }
    }

    for (const con of table.constraintDiffs) {
      if (con.before && con.before.type !== 'FOREIGN KEY' && con.status !== 'unchanged') {
        script.dropOthers.push({
          sql: `ALTER TABLE ${qualified(table.name)}\n  DROP CONSTRAINT ${ident(con.name)};`,
          table: table.name,
          part: { type: 'constraint', name: con.name },
          optional: isReplaced(table.name, con.name)
            ? undefined
            : optional('constraint', table.name, con.name, `Drop constraint ${con.name} of ${table.name}`),
        });
      }
      if (con.after && (con.status === 'added' || con.status === 'changed')) {
        addConstraint(table.name, con.name, con.after);
      }
    }

    for (const idx of table.indexDiffs) {
      if (idx.before && idx.status !== 'unchanged') {
        script.dropOthers.push({
          sql: `DROP INDEX ${qualified(idx.name)};`,
          table: table.name,
          part: { type: 'index', name: idx.name },
          optional: isReplaced(table.name, idx.name)
            ? undefined
            : optional('index', table.name, idx.name, `Drop index ${idx.name} of ${table.name}`),
        });
      }
      if (idx.after && (idx.status === 'added' || idx.status === 'changed')) {
        addIndex(table.name, idx.after, false);
      }
    }
  }
  return script;
}

/** Definitions name objects of the compared schema without a qualifier. */
export const migrationSearchPath = (sourceSchema: string, targetSchema: string): string =>
  targetSchema === 'public' && sourceSchema !== 'public' ? `${ident(sourceSchema)}, public` : ident(sourceSchema);

/**
 * SQL statements to migrate the tables of **source** toward **target**.
 *
 * Order: drops of foreign keys, then of other constraints and indexes; tables and
 * columns; primary, unique and exclusion keys; checks; indexes; and foreign keys
 * once every table and key exists. Drops that lose something are commented out.
 */
export function buildMigrationStatements(
  sourceSchema: string,
  targetSchema: string,
  diffs: TableDiff[],
): string[] {
  const script = collectTableScript(sourceSchema, targetSchema, diffs);
  const text = (item: Item): string => {
    if (!item.optional) {
      return item.sql;
    }
    return item.sql.startsWith('DROP TABLE')
      ? `-- Table removed in ${inComment(targetSchema)}\n-- ${inComment(item.sql)} -- Uncomment to drop`
      : `${commented(item.sql)} -- Uncomment to drop`;
  };
  const statements = [
    ...script.dropForeignKeys.map(text), ...script.dropOthers.map(text), ...script.sequences.values(),
    ...script.tables.map(text), ...script.columns.map(text), ...script.owners, ...script.keys.map(text),
    ...script.checks.map(text), ...script.indexes.map(text), ...script.foreignKeys.map(text),
    ...[...script.dropColumns, ...script.dropTables].map(text),
  ];
  if (statements.length > 0) {
    statements.unshift(`SET LOCAL search_path TO ${migrationSearchPath(sourceSchema, targetSchema)};`);
  }
  return [...script.notes, ...statements];
}
