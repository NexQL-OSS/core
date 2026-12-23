import * as vscode from 'vscode';
import { SqlFileController, sqlFilesEnabled } from './SqlFileController';
import { fileStatements } from './sqlFileStatements';

/** Extensions that put their own "Run" above statements. */
const OTHER_SQL_EXTENSIONS = [
  'mtxr.sqltools',
  'ms-mssql.mssql',
  'ms-ossdata.vscode-pgsql',
  'cweijan.vscode-postgresql-client2',
  'cweijan.vscode-mysql-client2',
  'cweijan.dbclient-jdbc',
  'dbcode.dbcode',
];
const MAX_LENSES = 500;

function lensEnabled(): boolean {
  const mode = vscode.workspace.getConfiguration('postgresExplorer.sqlFiles').get<string>('codeLens', 'auto');
  return mode === 'on' || (mode === 'auto' && !OTHER_SQL_EXTENSIONS.some((id) => vscode.extensions.getExtension(id)));
}

/** One "Run" above each statement of a connected file. */
export class SqlFileCodeLensProvider implements vscode.CodeLensProvider {
  provideCodeLenses(document: vscode.TextDocument): vscode.CodeLens[] {
    if (!sqlFilesEnabled() || !SqlFileController.get()?.bindings.get(document.uri) || !lensEnabled()) {
      return [];
    }
    const text = document.getText();
    return fileStatements(text)
      .slice(0, MAX_LENSES)
      .map(({ start }) => {
        const at = document.positionAt(start);
        return new vscode.CodeLens(new vscode.Range(at, at), {
          title: '$(play) Run',
          tooltip: 'Run this statement with NexQL',
          command: 'postgres-explorer.sqlFile.runStatement',
          arguments: [document.uri, start],
        });
      });
  }
}
