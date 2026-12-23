/**
 * Snapshot of a single schema for comparison (tables, columns, constraints, indexes).
 *
 * Definitions and expressions are deparsed with the schema on `search_path`, so
 * names inside that schema are unqualified and two schemas compare equal.
 */

export interface SchemaSnapshot {
  tables: TableSnapshot[];
  /** Views, functions, types and the other objects that are not tables. */
  objects?: SchemaObject[];
  /** `pg_depend` edges between the objects of the snapshot. */
  dependencies?: SchemaDependency[];
  /** Objects that exist but are not compared, e.g. `domain positive`. */
  unsupported?: string[];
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
  rowSecurity?: boolean;
  forceRowSecurity?: boolean;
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
  /** The definition names objects of the schema, so it only parses with the schema on `search_path`. */
  needsPath?: boolean;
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

export interface ViewColumn {
  name: string;
  type: string;
}

export interface ViewObject {
  kind: 'view';
  name: string;
  /** `pg_get_viewdef` without the closing semicolon. */
  definition: string;
  columns: ViewColumn[];
  /** `reloptions`, e.g. `security_barrier=true`. */
  options: string[];
}

export interface MaterializedViewObject {
  kind: 'matview';
  name: string;
  definition: string;
  options: string[];
  indexes: IndexSnapshot[];
}

export interface FunctionObject {
  kind: 'function';
  name: string;
  /** Input argument types, which tell overloads apart. */
  argTypes: string;
  /** `pg_get_functiondef` with the schema left out of the header. */
  definition: string;
  procedure: boolean;
  result: string;
  /** Argument names with their modes, in order. */
  argNames: string;
  argDefaults: number;
}

export interface EnumObject {
  kind: 'enum';
  name: string;
  values: string[];
}

export interface SequenceObject {
  kind: 'sequence';
  name: string;
  data_type: string;
  options: string[];
  ownedBy: { table: string; column: string } | null;
}

export interface TriggerObject {
  kind: 'trigger';
  name: string;
  table: string;
  /** `pg_get_triggerdef` with the table unqualified. */
  definition: string;
  /** `pg_trigger.tgenabled`. */
  enabled: 'O' | 'D' | 'R' | 'A';
}

export interface PolicyObject {
  kind: 'policy';
  name: string;
  table: string;
  command: 'ALL' | 'SELECT' | 'INSERT' | 'UPDATE' | 'DELETE';
  permissive: boolean;
  /** Empty means PUBLIC. */
  roles: string[];
  using: string | null;
  check: string | null;
}

export interface ExtensionObject {
  kind: 'extension';
  name: string;
  version: string;
  /** Where its objects live; null when that is the compared schema. */
  schema: string | null;
}

export type SchemaObject =
  | ViewObject
  | MaterializedViewObject
  | FunctionObject
  | EnumObject
  | SequenceObject
  | TriggerObject
  | PolicyObject
  | ExtensionObject;

export type SchemaObjectKind = SchemaObject['kind'] | 'table' | 'partitioned';

export interface SchemaDependency {
  /** {@link objectKey} of the object that needs `to`. */
  from: string;
  to: string;
  /** Column of `to` that is used, or `#name` for one of its constraints. */
  column?: string;
}

export interface ObjectDiff {
  key: string;
  kind: SchemaObject['kind'];
  name: string;
  table?: string;
  status: DiffStatus;
  before?: SchemaObject;
  after?: SchemaObject;
}
