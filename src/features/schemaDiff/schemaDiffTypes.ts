/**
 * Snapshot of a single schema for comparison (tables, columns, constraints, indexes).
 *
 * Definitions and expressions are deparsed with the schema on `search_path`, so
 * names inside that schema are unqualified and two schemas compare equal.
 */

export interface SchemaSnapshot {
  tables: TableSnapshot[];
  /** Partitioned tables, which are listed but not compared. */
  partitionedTables?: PartitionedTableSnapshot[];
  /** `server_version_num` of the server the snapshot was read from. */
  serverVersion?: number;
}

export interface PartitionedTableSnapshot {
  name: string;
  partitionKey: string;
  partitions: string[];
}

export interface TableSnapshot {
  name: string;
  schema: string;
  columns: ColumnSnapshot[];
  constraints: ConstraintSnapshot[];
  /** Indexes that do not back a constraint. */
  indexes: IndexSnapshot[];
}

export interface ColumnSnapshot {
  column_name: string;
  data_type: string;
  not_null: boolean;
  default_value: string | null;
  ordinal: number;
  collation?: string | null;
  /** `pg_attribute.attgenerated`: stored or virtual. */
  generated?: '' | 's' | 'v';
  generation_expression?: string | null;
  /** `pg_attribute.attidentity`: ALWAYS or BY DEFAULT. */
  identity?: '' | 'a' | 'd';
  /** Sequence options of an identity column, one clause each. */
  identity_options?: string[] | null;
  /** Sequences of this schema that the default reads, e.g. for `serial`. */
  sequences?: SequenceSnapshot[];
}

export interface SequenceSnapshot {
  name: string;
  data_type: string;
  options: string[];
  /** Owned by this column, so it is dropped with it. */
  owned: boolean;
}

export interface ConstraintSnapshot {
  name: string;
  type: string;
  definition: string;
  /** Set on foreign keys that reference a table of the same schema. */
  references?: {
    table: string;
    /** Constraint or index the foreign key depends on. */
    index: string;
    partitioned: boolean;
  } | null;
}

export interface IndexSnapshot {
  name: string;
  /** Everything after `ON table`, starting with `USING`. */
  definition: string;
  is_unique: boolean;
  is_primary: boolean;
}

export type DiffStatus = 'added' | 'removed' | 'changed' | 'unchanged';

export interface TableDiff {
  name: string;
  status: DiffStatus;
  columnDiffs: ColumnDiff[];
  constraintDiffs: ConstraintDiff[];
  indexDiffs: IndexDiff[];
  /** Why the table is not compared. */
  unsupported?: string;
  /** `server_version_num` of the source server. */
  serverVersion?: number;
}

export interface ColumnDiff {
  name: string;
  status: DiffStatus;
  before?: ColumnSnapshot;
  after?: ColumnSnapshot;
}

export interface ConstraintDiff {
  name: string;
  status: DiffStatus;
  before?: ConstraintSnapshot;
  after?: ConstraintSnapshot;
}

export interface IndexDiff {
  name: string;
  status: DiffStatus;
  before?: IndexSnapshot;
  after?: IndexSnapshot;
}
