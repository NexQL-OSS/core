/**
 * Differences between the objects of two schemas that are not tables:
 * views, materialized views, functions, enums, triggers, sequences,
 * policies and extensions. Pure.
 */
import type {
  DiffStatus,
  ObjectDiff,
  SchemaObject,
  SchemaObjectKind,
  SchemaSnapshot,
} from './schemaDiffTypes';

/** Identity of an object within a schema. Functions are told apart by argument types. */
export function objectKey(kind: SchemaObjectKind, name: string, table?: string): string {
  return JSON.stringify(table === undefined ? [kind, name] : [kind, table, name]);
}

export function keyOf(object: SchemaObject): string {
  switch (object.kind) {
    case 'function':
      return objectKey('function', `${object.name}(${object.argTypes})`);
    case 'trigger':
    case 'policy':
      return objectKey(object.kind, object.name, object.table);
    default:
      return objectKey(object.kind, object.name);
  }
}

/** Name as shown to the user, e.g. `add_one(integer)` or `orders.touch`. */
export function displayName(object: SchemaObject): string {
  switch (object.kind) {
    case 'function':
      return `${object.name}(${object.argTypes})`;
    case 'trigger':
    case 'policy':
      return `${object.table}.${object.name}`;
    default:
      return object.name;
  }
}

/** What makes two objects with the same key equal. */
function signature(object: SchemaObject): string {
  switch (object.kind) {
    case 'view':
      return JSON.stringify([object.definition, object.columns, [...object.options].sort()]);
    case 'matview':
      return JSON.stringify([
        object.definition,
        [...object.options].sort(),
        object.indexes.map((i) => [i.name, i.definition, i.is_unique]).sort(),
      ]);
    case 'function':
      return object.definition;
    case 'enum':
      return JSON.stringify(object.values);
    case 'sequence':
      return JSON.stringify([object.data_type, object.options, object.ownedBy]);
    case 'trigger':
      return JSON.stringify([object.definition, object.enabled]);
    case 'policy':
      return JSON.stringify([object.command, object.permissive, [...object.roles].sort(), object.using, object.check]);
    case 'extension':
      // Installed or not; a version difference is reported as a note.
      return '';
  }
}

export function diffObjects(current: SchemaSnapshot, desired: SchemaSnapshot): ObjectDiff[] {
  const before = new Map((current.objects ?? []).map((o) => [keyOf(o), o]));
  const after = new Map((desired.objects ?? []).map((o) => [keyOf(o), o]));
  const diffs: ObjectDiff[] = [];
  for (const key of new Set([...before.keys(), ...after.keys()])) {
    const from = before.get(key);
    const to = after.get(key);
    const object = (to ?? from)!;
    let status: DiffStatus = 'unchanged';
    if (!from) {
      status = 'added';
    } else if (!to) {
      status = 'removed';
    } else if (signature(from) !== signature(to)) {
      status = 'changed';
    }
    diffs.push({
      key,
      kind: object.kind,
      name: displayName(object),
      table: object.kind === 'trigger' || object.kind === 'policy' ? object.table : undefined,
      status,
      before: from,
      after: to,
    });
  }
  const order: Record<DiffStatus, number> = { changed: 0, added: 1, removed: 2, unchanged: 3 };
  return diffs.sort((a, b) => order[a.status] - order[b.status] || a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name));
}
