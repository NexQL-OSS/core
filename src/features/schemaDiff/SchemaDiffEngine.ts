import type {
  ColumnDiff,
  ColumnSnapshot,
  ConstraintDiff,
  ConstraintSnapshot,
  DiffStatus,
  IndexDiff,
  IndexSnapshot,
  PartitionedTableSnapshot,
  SchemaSnapshot,
  TableDiff,
} from './schemaDiffTypes';

/**
 * Pure diff + migration statement generation (no VS Code / I/O).
 * Used by {@link SchemaDiffPanel} and unit tests.
 */
export function computeSchemaDiff(source: SchemaSnapshot, target: SchemaSnapshot): TableDiff[] {
  const diffs: TableDiff[] = [];
  const partitioned = new Map<string, PartitionedTableSnapshot>(
    [...(source.partitionedTables ?? []), ...(target.partitionedTables ?? [])].map((t) => [t.name, t]),
  );
  const sourceMap = new Map(source.tables.filter((t) => !partitioned.has(t.name)).map((t) => [t.name, t]));
  const targetMap = new Map(target.tables.filter((t) => !partitioned.has(t.name)).map((t) => [t.name, t]));

  const allTableNames = new Set([...sourceMap.keys(), ...targetMap.keys()]);

  for (const tableName of allTableNames) {
    const srcTable = sourceMap.get(tableName);
    const tgtTable = targetMap.get(tableName);

    if (!srcTable) {
      diffs.push({
        name: tableName,
        status: 'added',
        columnDiffs: (tgtTable!.columns || []).map((c) => ({ name: c.column_name, status: 'added', after: c })),
        constraintDiffs: (tgtTable!.constraints || []).map((c) => ({ name: c.name, status: 'added', after: c })),
        indexDiffs: (tgtTable!.indexes || []).map((i) => ({ name: i.name, status: 'added', after: i })),
      });
      continue;
    }

    if (!tgtTable) {
      diffs.push({
        name: tableName,
        status: 'removed',
        columnDiffs: (srcTable.columns || []).map((c) => ({ name: c.column_name, status: 'removed', before: c })),
        constraintDiffs: (srcTable.constraints || []).map((c) => ({ name: c.name, status: 'removed', before: c })),
        indexDiffs: (srcTable.indexes || []).map((i) => ({ name: i.name, status: 'removed', before: i })),
      });
      continue;
    }

    const columnDiffs = diffColumns(srcTable.columns, tgtTable.columns);
    const constraintDiffs = diffConstraints(srcTable.constraints, tgtTable.constraints);
    const indexDiffs = diffIndexes(srcTable.indexes, tgtTable.indexes);

    const hasChanges =
      columnDiffs.some((d) => d.status !== 'unchanged') ||
      constraintDiffs.some((d) => d.status !== 'unchanged') ||
      indexDiffs.some((d) => d.status !== 'unchanged');

    diffs.push({
      name: tableName,
      status: hasChanges ? 'changed' : 'unchanged',
      columnDiffs,
      constraintDiffs,
      indexDiffs,
    });
  }

  for (const table of partitioned.values()) {
    const partitions = table.partitions.length ? table.partitions.join(', ') : 'none';
    diffs.push({
      name: table.name,
      status: 'unchanged',
      columnDiffs: [],
      constraintDiffs: [],
      indexDiffs: [],
      unsupported: `partitioned table (${table.partitionKey}; partitions: ${partitions}). Partitions are not supported yet.`,
    });
  }

  for (const diff of diffs) {
    diff.serverVersion = source.serverVersion;
  }

  const order: Record<DiffStatus, number> = { changed: 0, added: 1, removed: 2, unchanged: 3 };
  diffs.sort((a, b) => order[a.status] - order[b.status]);

  return diffs;
}

export function diffColumns(src: ColumnSnapshot[], tgt: ColumnSnapshot[]): ColumnDiff[] {
  const srcMap = new Map(src.map((c) => [c.column_name, c]));
  const tgtMap = new Map(tgt.map((c) => [c.column_name, c]));
  const diffs: ColumnDiff[] = [];

  for (const [name, srcCol] of srcMap) {
    const tgtCol = tgtMap.get(name);
    if (!tgtCol) {
      diffs.push({ name, status: 'removed', before: srcCol });
    } else {
      const changed =
        srcCol.data_type !== tgtCol.data_type ||
        srcCol.not_null !== tgtCol.not_null ||
        (srcCol.default_value || '') !== (tgtCol.default_value || '') ||
        (srcCol.collation || '') !== (tgtCol.collation || '') ||
        (srcCol.generated || '') !== (tgtCol.generated || '') ||
        (srcCol.generation_expression || '') !== (tgtCol.generation_expression || '') ||
        (srcCol.identity || '') !== (tgtCol.identity || '') ||
        String(srcCol.identity_options || '') !== String(tgtCol.identity_options || '');
      diffs.push({ name, status: changed ? 'changed' : 'unchanged', before: srcCol, after: tgtCol });
    }
  }
  for (const [name, tgtCol] of tgtMap) {
    if (!srcMap.has(name)) {
      diffs.push({ name, status: 'added', after: tgtCol });
    }
  }
  return diffs;
}

export function diffConstraints(src: ConstraintSnapshot[], tgt: ConstraintSnapshot[]): ConstraintDiff[] {
  const srcMap = new Map(src.map((c) => [c.name, c]));
  const tgtMap = new Map(tgt.map((c) => [c.name, c]));
  const diffs: ConstraintDiff[] = [];

  for (const [name, srcCon] of srcMap) {
    const tgtCon = tgtMap.get(name);
    if (!tgtCon) {
      diffs.push({ name, status: 'removed', before: srcCon });
    } else {
      const changed = srcCon.definition !== tgtCon.definition;
      diffs.push({ name, status: changed ? 'changed' : 'unchanged', before: srcCon, after: tgtCon });
    }
  }
  for (const [name, tgtCon] of tgtMap) {
    if (!srcMap.has(name)) {
      diffs.push({ name, status: 'added', after: tgtCon });
    }
  }
  return diffs;
}

export function diffIndexes(src: IndexSnapshot[], tgt: IndexSnapshot[]): IndexDiff[] {
  const srcMap = new Map(src.map((i) => [i.name, i]));
  const tgtMap = new Map(tgt.map((i) => [i.name, i]));
  const diffs: IndexDiff[] = [];

  for (const [name, srcIdx] of srcMap) {
    const tgtIdx = tgtMap.get(name);
    if (!tgtIdx) {
      diffs.push({ name, status: 'removed', before: srcIdx });
    } else {
      const changed = srcIdx.definition !== tgtIdx.definition || srcIdx.is_unique !== tgtIdx.is_unique;
      diffs.push({ name, status: changed ? 'changed' : 'unchanged', before: srcIdx, after: tgtIdx });
    }
  }
  for (const [name, tgtIdx] of tgtMap) {
    if (!srcMap.has(name)) {
      diffs.push({ name, status: 'added', after: tgtIdx });
    }
  }
  return diffs;
}

const ident = (name: string): string => `"${name.replace(/"/g, '""')}"`;

/** Text for a `--` comment: a line break in a name must not end the comment. */
const inComment = (text: string): string => text.replace(/[\r\n]+/g, ' ');

const commented = (statement: string): string => statement.split('\n').map((line) => `-- ${line}`).join('\n');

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

/** Statements of the script, grouped so that each group only needs the ones before it. */
interface Script {
  notes: string[];
  dropForeignKeys: string[];
  dropOthers: string[];
  sequences: Map<string, string>;
  tables: string[];
  columns: string[];
  owners: string[];
  keys: string[];
  checks: string[];
  indexes: string[];
  foreignKeys: string[];
  dropColumnsAndTables: string[];
}

function addSequences(script: Script, schema: string, table: string, column: ColumnSnapshot): void {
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

function changeColumn(script: Script, schema: string, table: TableDiff, before: ColumnSnapshot, after: ColumnSnapshot): void {
  const alter = `ALTER TABLE ${ident(schema)}.${ident(table.name)}\n  ALTER COLUMN ${ident(after.column_name)}`;
  const push = (action: string) => script.columns.push(`${alter} ${action};`);
  const version = table.serverVersion ?? 0;

  if ((before.generated || '') !== (after.generated || '')) {
    if (before.generated === 's' && !after.generated && version >= 130000) {
      push('DROP EXPRESSION');
    } else {
      script.columns.push(
        `-- Column ${inComment(table.name)}.${inComment(after.column_name)} changes between generated and plain (or stored and virtual).\n` +
          `-- PostgreSQL cannot do this in place: drop the column and add it as ${inComment(columnDefinition(after))}`,
      );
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
  if (before.data_type !== after.data_type || (before.collation || '') !== (after.collation || '')) {
    push(`TYPE ${after.data_type}${after.collation ? ` COLLATE ${after.collation}` : ''}`);
  }
  if (before.not_null !== after.not_null) {
    push(`${after.not_null ? 'SET' : 'DROP'} NOT NULL`);
  }
  if (defaultChanged && after.default_value) {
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
      script.columns.push(
        `-- The expression of generated column ${inComment(table.name)}.${inComment(after.column_name)} differs.\n` +
          `-- Before PostgreSQL 17 it cannot be changed in place: drop the column and add it as ${inComment(columnDefinition(after))}`,
      );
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

/**
 * SQL statements to migrate **source** schema toward **target** (source = current, target = desired).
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
  const script: Script = {
    notes: [], dropForeignKeys: [], dropOthers: [], sequences: new Map(), tables: [], columns: [],
    owners: [], keys: [], checks: [], indexes: [], foreignKeys: [], dropColumnsAndTables: [],
  };
  const qualified = (name: string) => `${ident(sourceSchema)}.${ident(name)}`;
  const replaced = new Map(diffs.map((t) => [t.name, t.status === 'changed' ? replacedNames(t) : new Set<string>()]));
  const isReplaced = (table?: string, name?: string) => !!table && !!name && !!replaced.get(table)?.has(name);

  const addConstraint = (table: string, name: string, constraint: NonNullable<ConstraintDiff['after']>) => {
    const sql = `ALTER TABLE ${qualified(table)}\n  ADD CONSTRAINT ${ident(name)} ${constraint.definition};`;
    if (constraint.type === 'FOREIGN KEY') {
      script.foreignKeys.push(
        constraint.references?.partitioned
          ? `-- Not applied: references a partitioned table.\n${commented(sql)}`
          : sql,
      );
    } else {
      (constraint.type === 'CHECK' ? script.checks : script.keys).push(sql);
    }
  };
  const addIndex = (table: string, index: IndexSnapshot) => {
    script.indexes.push(
      `CREATE ${index.is_unique ? 'UNIQUE ' : ''}INDEX ${ident(index.name)} ON ${qualified(table)} ${index.definition};`,
    );
  };

  for (const table of diffs) {
    if (table.unsupported) {
      script.notes.push(`-- Not compared: ${inComment(ident(table.name))} is a ${inComment(table.unsupported)}`);
      continue;
    }

    if (table.status === 'added') {
      const columns = table.columnDiffs.flatMap((c) => (c.after ? [c.after] : []));
      columns.forEach((column) => addSequences(script, sourceSchema, table.name, column));
      script.tables.push(
        `-- Table added in ${inComment(targetSchema)}\nCREATE TABLE ${qualified(table.name)} (\n` +
          `${columns.map((c) => `  ${columnDefinition(c)}`).join(',\n')}\n);`,
      );
      table.constraintDiffs.forEach((c) => c.after && addConstraint(table.name, c.name, c.after));
      table.indexDiffs.forEach((i) => i.after && addIndex(table.name, i.after));
      continue;
    }

    // Foreign keys go first: their own change, or the change of the key they depend on.
    for (const con of table.constraintDiffs) {
      const before = con.before;
      if (!before || before.type !== 'FOREIGN KEY') {
        continue;
      }
      const drop = `ALTER TABLE ${qualified(table.name)}\n  DROP CONSTRAINT ${ident(con.name)};`;
      const keyRebuilt = isReplaced(before.references?.table, before.references?.index);
      if (con.status === 'changed' || keyRebuilt || isReplaced(table.name, con.name)) {
        script.dropForeignKeys.push(drop);
        // A changed key is added again with its new definition further down.
        if (con.status === 'unchanged' && con.after) {
          addConstraint(table.name, con.name, con.after);
        }
      } else if (con.status === 'removed') {
        script.dropForeignKeys.push(`${commented(drop)} -- Uncomment to drop`);
      }
    }

    if (table.status === 'removed') {
      script.dropColumnsAndTables.push(
        `-- Table removed in ${inComment(targetSchema)}\n-- DROP TABLE ${inComment(qualified(table.name))}; -- Uncomment to drop`,
      );
      continue;
    }

    for (const col of table.columnDiffs) {
      if (col.status === 'added' && col.after) {
        addSequences(script, sourceSchema, table.name, col.after);
        script.columns.push(`ALTER TABLE ${qualified(table.name)}\n  ADD COLUMN ${columnDefinition(col.after)};`);
      } else if (col.status === 'removed') {
        script.dropColumnsAndTables.push(
          `${commented(`ALTER TABLE ${qualified(table.name)}\n  DROP COLUMN ${ident(col.name)};`)} -- Uncomment to drop`,
        );
      } else if (col.status === 'changed' && col.before && col.after) {
        changeColumn(script, sourceSchema, table, col.before, col.after);
      }
    }

    for (const con of table.constraintDiffs) {
      if (con.before && con.before.type !== 'FOREIGN KEY' && con.status !== 'unchanged') {
        const drop = `ALTER TABLE ${qualified(table.name)}\n  DROP CONSTRAINT ${ident(con.name)};`;
        script.dropOthers.push(isReplaced(table.name, con.name) ? drop : `${commented(drop)} -- Uncomment to drop`);
      }
      if (con.after && (con.status === 'added' || con.status === 'changed')) {
        addConstraint(table.name, con.name, con.after);
      }
    }

    for (const idx of table.indexDiffs) {
      if (idx.before && idx.status !== 'unchanged') {
        const drop = `DROP INDEX ${qualified(idx.name)};`;
        script.dropOthers.push(isReplaced(table.name, idx.name) ? drop : `${commented(drop)} -- Uncomment to drop`);
      }
      if (idx.after && (idx.status === 'added' || idx.status === 'changed')) {
        addIndex(table.name, idx.after);
      }
    }
  }

  const statements = [
    ...script.dropForeignKeys, ...script.dropOthers, ...script.sequences.values(), ...script.tables,
    ...script.columns, ...script.owners, ...script.keys, ...script.checks, ...script.indexes,
    ...script.foreignKeys, ...script.dropColumnsAndTables,
  ];
  if (statements.length > 0) {
    // Definitions name objects of the compared schema without a qualifier.
    const path = targetSchema === 'public' && sourceSchema !== 'public'
      ? `${ident(sourceSchema)}, public`
      : ident(sourceSchema);
    statements.unshift(`SET LOCAL search_path TO ${path};`);
  }
  return [...script.notes, ...statements];
}
