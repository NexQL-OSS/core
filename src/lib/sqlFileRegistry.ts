import type * as vscode from 'vscode';

/**
 * Which `.sql` files the user connected to a database.
 * Kept apart from `features/sqlFile` so that completion, formatting and the status bar can ask
 * without loading the feature.
 */
export interface SqlFileConnection {
  connectionId: string;
  database: string;
}

type Lookup = (uri: vscode.Uri) => SqlFileConnection | undefined;

let lookup: Lookup = () => undefined;

export function setSqlFileLookup(next: Lookup | undefined): void {
  lookup = next ?? (() => undefined);
}

export function getSqlFileConnection(uri: vscode.Uri): SqlFileConnection | undefined {
  return lookup(uri);
}

export function isBoundSqlFile(document: Pick<vscode.TextDocument, 'uri'>): boolean {
  return lookup(document.uri) !== undefined;
}
