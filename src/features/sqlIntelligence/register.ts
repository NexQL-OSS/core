/**
 * Hover and go to definition (preview) in notebook cells and in `.sql` files connected to NexQL,
 * from the catalog that completion caches. Off unless `postgresExplorer.sqlIntelligence.enabled`.
 * Nothing runs while typing.
 */
import * as vscode from 'vscode';
import { getSqlFileConnection, type SqlFileConnection } from '../../lib/sqlFileRegistry';
import { SqlCompletionProvider, type CatalogSnapshot } from '../../providers/SqlCompletionProvider';
import { ConnectionManager } from '../../services/ConnectionManager';
import { createDdlUri, type DdlViewerTarget } from '../../services/DdlViewerService';
import { runSshInBackground } from '../../services/ssh/sshContext';
import { ConnectionUtils } from '../../utils/connectionUtils';
import {
  columnText, functionText, localText, relationText,
  type FunctionDetail, type RelationDetail,
} from './hoverText';
import { hasNameAt, resolveSqlName, searchPathSetIn, type CatalogLookup, type Resolution, type Target } from './resolve';

const SECTION = 'postgresExplorer.sqlIntelligence';
const DETAIL_TTL_MS = 120_000;
const NOTEBOOK_TYPES = new Set(['postgres-notebook', 'postgres-query']);

export const RELATION_SQL = `
  SELECT c.relkind::text AS relkind, c.relispartition AS "isPartition",
         obj_description(c.oid, 'pg_class') AS comment,
         COALESCE((SELECT json_agg(json_build_object(
             'name', a.attname, 'type', format_type(a.atttypid, a.atttypmod), 'notNull', a.attnotnull,
             'comment', col_description(c.oid, a.attnum),
             'primaryKey', EXISTS (SELECT 1 FROM pg_constraint pk
                                    WHERE pk.conrelid = c.oid AND pk.contype = 'p' AND a.attnum = ANY (pk.conkey))
           ) ORDER BY a.attnum)
           FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped), '[]') AS columns,
         COALESCE((SELECT json_agg(json_build_object(
             'columns', (SELECT json_agg(a.attname ORDER BY k.n) FROM unnest(f.conkey) WITH ORDINALITY k(num, n)
                           JOIN pg_attribute a ON a.attrelid = f.conrelid AND a.attnum = k.num),
             'schema', rn.nspname, 'table', r.relname,
             'references', (SELECT json_agg(a.attname ORDER BY k.n) FROM unnest(f.confkey) WITH ORDINALITY k(num, n)
                              JOIN pg_attribute a ON a.attrelid = f.confrelid AND a.attnum = k.num)
           ) ORDER BY f.conname)
           FROM pg_constraint f
           JOIN pg_class r ON r.oid = f.confrelid
           JOIN pg_namespace rn ON rn.oid = r.relnamespace
           WHERE f.conrelid = c.oid AND f.contype = 'f'), '[]') AS "foreignKeys"
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
   WHERE n.nspname = $1 AND c.relname = $2`;

export const FUNCTION_SQL = `
  SELECT p.prokind::text AS prokind, pg_get_function_arguments(p.oid) AS arguments,
         pg_get_function_result(p.oid) AS result, l.lanname AS language,
         obj_description(p.oid, 'pg_proc') AS comment
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    JOIN pg_language l ON l.oid = p.prolang
   WHERE n.nspname = $1 AND p.proname = $2
   ORDER BY p.oid
   LIMIT 5`;

/** The schemas the server searches, `$user` resolved and missing ones left out. */
export const SEARCH_PATH_SQL = 'SELECT current_schemas(false)::text[] AS path';

interface Index {
  relations: Set<string>;
  columns: Set<string>;
  functions: Set<string>;
}

const indexes = new WeakMap<CatalogSnapshot, Index>();
const key = (...parts: string[]): string => parts.join('\u0000');

/** Built once per loaded catalog. */
export function indexCatalog(catalog: CatalogSnapshot): Index {
  let index = indexes.get(catalog);
  if (!index) {
    index = { relations: new Set(), columns: new Set(), functions: new Set() };
    for (const o of catalog.objects) {
      const routine = o.objectType === 'function' || o.objectType === 'procedure';
      (routine ? index.functions : index.relations).add(key(o.schema, o.objectName));
    }
    // Partitions and foreign tables are only known by their columns.
    for (const c of catalog.columns) {
      index.relations.add(key(c.schema, c.tableName));
      index.columns.add(key(c.schema, c.tableName, c.columnName));
    }
    indexes.set(catalog, index);
  }
  return index;
}

export function catalogLookup(catalog: CatalogSnapshot, searchPath: readonly string[]): CatalogLookup {
  const index = indexCatalog(catalog);
  return {
    searchPath,
    hasRelation: (schema, name) => index.relations.has(key(schema, name)),
    hasColumn: (schema, relation, column) => index.columns.has(key(schema, relation, column)),
    hasFunction: (schema, name) => index.functions.has(key(schema, name)),
  };
}

interface Place {
  connection: SqlFileConnection;
  /** The text that decides the meaning, and the position in it. */
  text: string;
  offset: number;
  /** SQL that ran before this text in the same session. */
  before: string;
}

/** Nothing for a document that is neither a NexQL notebook cell nor a connected `.sql` file. */
function placeOf(document: vscode.TextDocument, position: vscode.Position): Place | undefined {
  const file = getSqlFileConnection(document.uri);
  if (file) {
    const text = document.getText();
    return { connection: file, text, offset: document.offsetAt(position), before: '' };
  }
  if (document.uri.scheme !== 'vscode-notebook-cell') {
    return undefined;
  }
  const uri = document.uri.toString();
  const notebook = vscode.workspace.notebookDocuments.find((n) => n.getCells().some((c) => c.document.uri.toString() === uri));
  const metadata = notebook && NOTEBOOK_TYPES.has(notebook.notebookType)
    ? ConnectionUtils.getEffectiveMetadata(notebook.metadata)
    : undefined;
  if (!notebook || !metadata?.connectionId) {
    return undefined;
  }
  const cells = notebook.getCells();
  const before = cells
    .slice(0, cells.findIndex((c) => c.document.uri.toString() === uri))
    .filter((c) => c.kind === vscode.NotebookCellKind.Code && c.document.languageId === 'sql')
    .map((c) => c.document.getText())
    .join('\n;\n');
  return {
    connection: { connectionId: metadata.connectionId, database: metadata.databaseName || metadata.database || 'postgres' },
    text: document.getText(),
    offset: document.offsetAt(position),
    before,
  };
}

export class SqlIntelligenceProvider implements vscode.HoverProvider, vscode.DefinitionProvider {
  private readonly cache = new Map<string, { at: number; value: Promise<unknown> }>();

  constructor(private readonly log: (message: string) => void) {}

  async provideHover(document: vscode.TextDocument, position: vscode.Position): Promise<vscode.Hover | undefined> {
    try {
      const found = await this.resolve(document, position);
      if (!found) {
        return undefined;
      }
      const text = await this.describe(found.place.connection, found.resolution.target);
      if (!text) {
        return undefined;
      }
      const markdown = new vscode.MarkdownString(text);
      markdown.isTrusted = false;
      markdown.supportHtml = false;
      return new vscode.Hover(markdown, range(document, found.resolution.span));
    } catch (error) {
      this.log(`hover failed: ${error instanceof Error ? error.message : error}`);
      return undefined;
    }
  }

  async provideDefinition(document: vscode.TextDocument, position: vscode.Position): Promise<vscode.Location | undefined> {
    try {
      const found = await this.resolve(document, position);
      if (!found) {
        return undefined;
      }
      const target = found.resolution.target;
      if (target.kind === 'cte' || target.kind === 'alias') {
        return new vscode.Location(document.uri, range(document, target.definition));
      }
      const ddl = await this.ddlTarget(found.place.connection, target);
      return ddl && new vscode.Location(createDdlUri(ddl), new vscode.Position(0, 0));
    } catch (error) {
      this.log(`go to definition failed: ${error instanceof Error ? error.message : error}`);
      return undefined;
    }
  }

  clear(): void {
    this.cache.clear();
  }

  private async resolve(document: vscode.TextDocument, position: vscode.Position): Promise<{ place: Place; resolution: Resolution } | undefined> {
    const place = placeOf(document, position);
    // Nothing to look up in a comment, a string or between words: do not connect for that.
    if (!place || !hasNameAt(place.text, place.offset)) {
      return undefined;
    }
    const { connectionId, database } = place.connection;
    let completion = SqlCompletionProvider.getInstance();
    if (!completion) {
      completion = new SqlCompletionProvider();
      SqlCompletionProvider.setInstance(completion);
    }
    const catalog = await runSshInBackground(() => completion.catalogFor(connectionId, database));
    if (!catalog) {
      return undefined;
    }
    const user = ConnectionUtils.findConnection(connectionId)?.username ?? '';
    const sql = place.before ? `${place.before}\n;\n${place.text}` : place.text;
    const searchPath = searchPathSetIn(sql, sql.length - place.text.length + place.offset, user)
      ?? await this.cached(place.connection, 'path', async (query) => ((await query(SEARCH_PATH_SQL, []))[0] as { path: string[] }).path);
    const resolution = resolveSqlName(place.text, place.offset, catalogLookup(catalog, searchPath));
    return resolution && { place, resolution };
  }

  private async describe(connection: SqlFileConnection, target: Target): Promise<string | undefined> {
    switch (target.kind) {
      case 'cte':
        return localText(target);
      case 'alias': {
        const of = target.of;
        if (typeof of !== 'string' && of.kind === 'relation') {
          const detail = await this.relation(connection, of.schema, of.name);
          return detail ? `${localText(target)}\n\n${relationText(of.schema, of.name, detail)}` : localText(target);
        }
        return localText(target);
      }
      case 'relation': {
        const detail = await this.relation(connection, target.schema, target.name);
        return detail && relationText(target.schema, target.name, detail);
      }
      case 'column': {
        const detail = await this.relation(connection, target.schema, target.table);
        return detail && columnText(target.schema, target.table, target.column, detail);
      }
      case 'function':
        return functionText(target.schema, target.name, await this.functions(connection, target.schema, target.name));
    }
  }

  private async ddlTarget(connection: SqlFileConnection, target: Exclude<Target, { kind: 'cte' | 'alias' }>): Promise<DdlViewerTarget | undefined> {
    const base = { connectionId: connection.connectionId, databaseName: connection.database, schema: target.schema };
    if (target.kind === 'function') {
      const [first] = await this.functions(connection, target.schema, target.name);
      return first && { ...base, objectType: first.prokind === 'p' ? 'procedure' : 'function', objectName: target.name };
    }
    const name = target.kind === 'column' ? target.table : target.name;
    const detail = await this.relation(connection, target.schema, name);
    if (!detail) {
      return undefined;
    }
    const objectType = detail.relkind === 'v' ? 'view'
      : detail.relkind === 'm' ? 'materialized-view'
        : detail.relkind === 'f' ? 'foreign-table'
          : detail.isPartition && detail.relkind === 'r' ? 'partition' : 'table';
    return { ...base, objectType, objectName: name };
  }

  private relation(connection: SqlFileConnection, schema: string, name: string): Promise<RelationDetail | undefined> {
    return this.cached(connection, key('relation', schema, name), async (query) => (await query(RELATION_SQL, [schema, name]))[0] as RelationDetail | undefined);
  }

  private functions(connection: SqlFileConnection, schema: string, name: string): Promise<FunctionDetail[]> {
    return this.cached(connection, key('function', schema, name), async (query) => (await query(FUNCTION_SQL, [schema, name])) as FunctionDetail[]);
  }

  /** One catalog query per object and TTL, never with a question to the user. */
  private cached<T>(
    connection: SqlFileConnection,
    what: string,
    load: (query: (sql: string, values: unknown[]) => Promise<unknown[]>) => Promise<T>,
  ): Promise<T> {
    const id = key(connection.connectionId, connection.database, what);
    const hit = this.cache.get(id);
    if (hit && Date.now() - hit.at < DETAIL_TTL_MS) {
      return hit.value as Promise<T>;
    }
    const value = runSshInBackground(async () => {
      const saved = ConnectionUtils.findConnection(connection.connectionId);
      if (!saved) {
        throw new Error('the connection no longer exists');
      }
      const client = await ConnectionManager.getInstance().getPooledClient({ ...saved, database: connection.database });
      try {
        return await load(async (sql, values) => (await client.query(sql, values)).rows);
      } finally {
        client.release();
      }
    });
    this.cache.set(id, { at: Date.now(), value });
    value.catch(() => this.cache.delete(id));
    return value;
  }
}

function range(document: vscode.TextDocument, span: { start: number; end: number }): vscode.Range {
  return new vscode.Range(document.positionAt(span.start), document.positionAt(span.end));
}

const SELECTOR: vscode.DocumentSelector = [
  { scheme: 'vscode-notebook-cell', language: 'sql' },
  { scheme: 'vscode-notebook-cell', language: 'postgres' },
  ...['file', 'untitled', 'vscode-remote', 'vscode-vfs'].flatMap((scheme) => [
    { scheme, language: 'sql' },
    { scheme, pattern: '**/*.{sql,SQL}' },
  ]),
];

/** Registers the providers while the setting is on, and follows it without a reload. */
export function registerSqlIntelligence(context: vscode.ExtensionContext, outputChannel: vscode.OutputChannel): void {
  let active: vscode.Disposable | undefined;
  const sync = (): void => {
    const enabled = vscode.workspace.getConfiguration(SECTION).get<boolean>('enabled', false);
    if (enabled && !active) {
      const provider = new SqlIntelligenceProvider((m) => outputChannel.appendLine(`[SqlIntelligence] ${m}`));
      const parts = [
        vscode.languages.registerHoverProvider(SELECTOR, provider),
        vscode.languages.registerDefinitionProvider(SELECTOR, provider),
      ];
      active = { dispose: () => { parts.forEach((p) => p.dispose()); provider.clear(); } };
    } else if (!enabled && active) {
      active.dispose();
      active = undefined;
    }
  };
  sync();
  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration(SECTION)) {
        sync();
      }
    }),
    { dispose: () => active?.dispose() },
  );
}
