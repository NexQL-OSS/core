import * as vscode from 'vscode';
import { SqlSafetyAnalyzer } from '../../services/sqlSafety';
import type { SqlFileSession } from './SqlFileSession';
import type { ResultTab } from './resultsModel';
import { explainIoOption } from '../../lib/postgresServerVersion';
import { fileStatements, locateRun, type RunnableSql } from './sqlFileStatements';

/** What the buttons of the results view do; the same for `.sql` files and Query Studio. */

/**
 * The statement with EXPLAIN in front. Undefined, with a message, when the text holds more than one:
 * EXPLAIN covers only the first, so the others would really run.
 */
export function explainStatement(sql: string, analyze: boolean, serverVersionNum = 0): string | undefined {
  if (fileStatements(sql).length > 1) {
    void vscode.window.showInformationMessage('Select one statement to explain.');
    return undefined;
  }
  if (/^\s*EXPLAIN\b/i.test(sql)) {
    return sql;
  }
  return (analyze ? `EXPLAIN (ANALYZE, BUFFERS${explainIoOption(serverVersionNum)}) ` : 'EXPLAIN ') + sql;
}

/** Puts the cursor where the server found the error, or at the statement when it did not say. */
export async function jumpToError(editor: vscode.TextEditor, run: RunnableSql | undefined, tab: ResultTab): Promise<void> {
  if (tab.kind !== 'error' || !run) {
    return;
  }
  const { document, viewColumn } = editor;
  const text = document.getText();
  // EXPLAIN adds a prefix that is not in the file.
  const prefix = text.startsWith(run.text, run.start) ? 0 : /^(EXPLAIN (\([A-Z, ]+\) )?)?/.exec(run.text)![0].length;
  const start = locateRun(text, { text: run.text.slice(prefix), start: run.start + prefix });
  if (start === undefined) {
    void vscode.window.showInformationMessage('The file changed since this run, so the place of the error is not known.');
    return;
  }
  const offset = tab.data.errorOffset ?? tab.data.statement?.start ?? 0;
  const at = document.positionAt(start + Math.max(0, offset - prefix));
  const shown = await vscode.window.showTextDocument(document, { viewColumn, preview: false });
  shown.selection = new vscode.Selection(at, at);
  shown.revealRange(new vscode.Range(at, at), vscode.TextEditorRevealType.InCenterIfOutsideViewport);
}

/** Exports the rows as shown. Only a cut-off result is read again, and only if it just reads. */
export async function exportResult(session: SqlFileSession | undefined, tab: ResultTab, format: string): Promise<void> {
  if (tab.kind !== 'result') {
    return;
  }
  const { columns, rows, exportQuery } = tab.data;
  const readAgain =
    tab.truncated && !!session && !!exportQuery && SqlSafetyAnalyzer.getInstance().isReadOnlyQuery(exportQuery);
  try {
    const { ExportRequestHandler } = await import('../../services/handlers/CoreHandlers');
    await new ExportRequestHandler().handle(
      { columns, rows, format, query: readAgain ? exportQuery : undefined },
      readAgain ? { rerun: (query) => session!.query(query) } : {},
    );
  } catch (err) {
    void vscode.window.showErrorMessage(`Export failed: ${err instanceof Error ? err.message : String(err)}`);
  }
}

/** Asks what to do with an open transaction. False when the user cancels or it could not be ended. */
export async function settleTransaction(
  session: SqlFileSession,
  name: string,
  connection: string,
  onCancel: string,
): Promise<boolean> {
  const failed = session.transaction === 'E';
  const choice = await vscode.window.showWarningMessage(
    `${name} has ${failed ? 'a failed' : 'an open'} transaction on ${connection}.`,
    {
      modal: true,
      detail: `${failed ? 'It can only be rolled back.' : 'Changes that are not committed are lost when the session ends.'} ${onCancel}`,
    },
    ...(failed ? ['Roll Back'] : ['Commit', 'Roll Back']),
  );
  if (choice !== 'Commit' && choice !== 'Roll Back') {
    return false;
  }
  try {
    await session.endTransaction(choice === 'Commit' ? 'COMMIT' : 'ROLLBACK');
    return true;
  } catch (err) {
    void vscode.window.showErrorMessage(`${choice} failed: ${err instanceof Error ? err.message : String(err)}`);
    return false;
  }
}
