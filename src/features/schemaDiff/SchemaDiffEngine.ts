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

export { buildMigrationStatements } from './tableStatements';
