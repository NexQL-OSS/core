/**
 * Hover text as Markdown. Names, types and comments come from the database or the document and are
 * escaped: they must never become markup, links or HTML.
 */
import type { Target } from './resolve';

export interface ColumnDetail {
  name: string;
  type: string;
  notNull: boolean;
  primaryKey: boolean;
  comment: string | null;
}

export interface ForeignKeyDetail {
  columns: string[];
  schema: string;
  table: string;
  references: string[];
}

export interface RelationDetail {
  relkind: string;
  isPartition: boolean;
  comment: string | null;
  columns: ColumnDetail[];
  foreignKeys: ForeignKeyDetail[];
}

export interface FunctionDetail {
  prokind: string;
  arguments: string;
  result: string | null;
  language: string;
  comment: string | null;
}

export const MAX_COLUMNS = 40;
const MAX_COMMENT = 500;

export function escapeMarkdown(text: string): string {
  return text.replace(/\s*[\r\n]+\s*/g, ' ').replace(/[\\`*_{}[\]()<>#+\-.!|~&:]/g, '\\$&');
}

function clip(text: string): string {
  return text.length > MAX_COMMENT ? `${text.slice(0, MAX_COMMENT)}…` : text;
}

function qualified(...parts: string[]): string {
  return `**${escapeMarkdown(parts.join('.'))}**`;
}

export function relationKind(detail: Pick<RelationDetail, 'relkind' | 'isPartition'>): string {
  switch (detail.relkind) {
    case 'v': return 'view';
    case 'm': return 'materialized view';
    case 'f': return 'foreign table';
    case 'p': return 'partitioned table';
    default: return detail.isPartition ? 'partition' : 'table';
  }
}

function keys(detail: RelationDetail, column: ColumnDetail): string {
  const out = column.primaryKey ? ['PK'] : [];
  for (const fk of detail.foreignKeys) {
    const at = fk.columns.indexOf(column.name);
    if (at >= 0) {
      out.push(`FK → ${escapeMarkdown(`${fk.schema}.${fk.table}.${fk.references[at]}`)}`);
    }
  }
  return out.join(', ');
}

export function relationText(schema: string, name: string, detail: RelationDetail): string {
  const lines = [`${qualified(schema, name)} — ${relationKind(detail)}`];
  if (detail.comment) {
    lines.push('', escapeMarkdown(clip(detail.comment)));
  }
  if (detail.columns.length) {
    lines.push('', '| Column | Type | Null | Key | Comment |', '| --- | --- | --- | --- | --- |');
    for (const c of detail.columns.slice(0, MAX_COLUMNS)) {
      lines.push(`| ${escapeMarkdown(c.name)} | ${escapeMarkdown(c.type)} | ${c.notNull ? 'not null' : 'null'} | ${keys(detail, c)} | ${escapeMarkdown(clip(c.comment ?? ''))} |`);
    }
    if (detail.columns.length > MAX_COLUMNS) {
      lines.push('', `${detail.columns.length - MAX_COLUMNS} more columns`);
    }
  }
  return lines.join('\n');
}

export function columnText(schema: string, table: string, name: string, detail: RelationDetail): string | undefined {
  const column = detail.columns.find((c) => c.name === name);
  if (!column) {
    return undefined;
  }
  const key = keys(detail, column);
  const lines = [
    `${qualified(schema, table, name)} — column of ${relationKind(detail)}`,
    '',
    `${escapeMarkdown(column.type)}, ${column.notNull ? 'not null' : 'nullable'}${key ? `, ${key}` : ''}`,
  ];
  if (column.comment) {
    lines.push('', escapeMarkdown(clip(column.comment)));
  }
  return lines.join('\n');
}

export function functionText(schema: string, name: string, overloads: FunctionDetail[]): string | undefined {
  if (!overloads.length) {
    return undefined;
  }
  return overloads.map((f) => {
    const kind = f.prokind === 'p' ? 'procedure' : f.prokind === 'a' ? 'aggregate function' : f.prokind === 'w' ? 'window function' : 'function';
    const returns = f.result ? ` → ${escapeMarkdown(f.result)}` : '';
    const lines = [`${qualified(schema, name)} — ${kind} (${escapeMarkdown(f.language)})`, '', `${escapeMarkdown(`${name}(${f.arguments})`)}${returns}`];
    if (f.comment) {
      lines.push('', escapeMarkdown(clip(f.comment)));
    }
    return lines.join('\n');
  }).join('\n\n---\n\n');
}

/** For names that the statement itself defines; needs nothing from the database. */
export function localText(target: Extract<Target, { kind: 'cte' | 'alias' }>): string {
  if (target.kind === 'cte') {
    const columns = target.columns.length ? `\n\nColumns: ${escapeMarkdown(target.columns.join(', '))}` : '';
    return `**${escapeMarkdown(target.name)}** — CTE of this statement${columns}`;
  }
  const of = target.of;
  let what: string;
  if (typeof of === 'string') {
    what = `a ${of}`;
  } else if (of.kind === 'relation' || of.kind === 'function') {
    what = escapeMarkdown(`${of.schema}.${of.name}`);
  } else {
    what = `CTE ${escapeMarkdown(of.kind === 'cte' ? of.name : '')}`;
  }
  return `**${escapeMarkdown(target.name)}** — alias for ${what}`;
}
