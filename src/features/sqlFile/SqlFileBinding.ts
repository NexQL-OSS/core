import * as vscode from 'vscode';
import { isQueryStudioSqlDocument } from '../../lib/nexqlSqlDocument';
import type { SqlFileConnection } from '../../lib/sqlFileRegistry';

const STORAGE_KEY = 'nexql.sqlFiles.bindings.v1';
const SCHEMES = new Set(['file', 'untitled', 'vscode-remote', 'vscode-vfs']);

/** Files the user may connect. Never notebooks, Query Studio scratch files or read-only views. */
export function canConnectSqlFile(document: Pick<vscode.TextDocument, 'uri' | 'languageId'>): boolean {
  if (!SCHEMES.has(document.uri.scheme) || isQueryStudioSqlDocument(document as vscode.TextDocument)) {
    return false;
  }
  return document.languageId === 'sql' || document.uri.path.toLowerCase().endsWith('.sql');
}

/**
 * Which file runs on which connection and database. Kept in workspace state: nothing is written into
 * the file or next to it, and the file keeps its language.
 */
export class SqlFileBindings implements vscode.Disposable {
  private readonly bindings: Map<string, SqlFileConnection>;
  private readonly changed = new vscode.EventEmitter<vscode.Uri>();
  readonly onDidChange = this.changed.event;

  constructor(private readonly state: vscode.Memento) {
    this.bindings = new Map(Object.entries(state.get<Record<string, SqlFileConnection>>(STORAGE_KEY) ?? {}));
    // An untitled file from an earlier window is a different file.
    for (const key of this.bindings.keys()) {
      if (key.startsWith('untitled:')) {
        this.bindings.delete(key);
      }
    }
  }

  get(uri: vscode.Uri): SqlFileConnection | undefined {
    return this.bindings.get(uri.toString());
  }

  uris(): vscode.Uri[] {
    return [...this.bindings.keys()].map((key) => vscode.Uri.parse(key));
  }

  async set(uri: vscode.Uri, connection: SqlFileConnection): Promise<void> {
    this.bindings.set(uri.toString(), { connectionId: connection.connectionId, database: connection.database });
    await this.save();
    this.changed.fire(uri);
  }

  async delete(uri: vscode.Uri): Promise<void> {
    if (this.bindings.delete(uri.toString())) {
      await this.save();
      this.changed.fire(uri);
    }
  }

  /** A file, or a folder with files in it, was renamed or moved. Returns the files that moved. */
  async rename(oldUri: vscode.Uri, newUri: vscode.Uri): Promise<Array<{ from: vscode.Uri; to: vscode.Uri }>> {
    const from = oldUri.toString();
    const moved: Array<{ from: vscode.Uri; to: vscode.Uri }> = [];
    for (const [key, value] of [...this.bindings]) {
      if (key === from || key.startsWith(`${from}/`)) {
        const target = newUri.toString() + key.slice(from.length);
        this.bindings.delete(key);
        this.bindings.set(target, value);
        moved.push({ from: vscode.Uri.parse(key), to: vscode.Uri.parse(target) });
      }
    }
    if (moved.length) {
      await this.save();
      moved.forEach((m) => this.changed.fire(m.to));
    }
    return moved;
  }

  async deleteTree(uri: vscode.Uri): Promise<void> {
    const root = uri.toString();
    for (const key of [...this.bindings.keys()]) {
      if (key === root || key.startsWith(`${root}/`)) {
        await this.delete(vscode.Uri.parse(key));
      }
    }
  }

  private async save(): Promise<void> {
    await this.state.update(STORAGE_KEY, Object.fromEntries(this.bindings));
  }

  dispose(): void {
    this.changed.dispose();
  }
}
