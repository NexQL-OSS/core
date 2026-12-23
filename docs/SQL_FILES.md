# Run .sql files

NexQL can run any `.sql` file on one of your connections. It does nothing in a file until you connect it: no language change, no shortcut, no suggestions, and nothing is written into the file or next to it.

## Connect a file

Click **NexQL: not connected** in the status bar, or run **NexQL: Connect This SQL File…**. If the folder has a `.nexql/config.toml` with a `default_profile` that you imported, that connection is offered first.

The choice is kept in the workspace. It follows the file when you rename or move it inside VS Code. **Disconnect This SQL File** removes it.

## Run

| Action | How |
|---|---|
| Statement at the cursor, or the selection | Ctrl+Enter (Cmd+Enter), or the button in the editor title |
| All statements | **Run All Statements in File**. On a production connection this always asks first |
| Plan as text | **Explain SQL Statement**, **Explain Analyze SQL Statement** |
| Stop | **Cancel** in the results, or the button in the editor title |

Files with psql commands (`\d`, `\copy`, `\gexec`) are not run, because the SQL may depend on them. Select the part you want to run.

The same checks as in notebooks apply: read-only mode, the confirmation for risky statements, and Sentinel colours.

## Results

Results open in the panel area, with one tab for each statement and the last 10 results of a run. Pinned results stay when you run again. The first 1,000 rows are loaded; **Load all rows** and export read the rest. Cells cannot be edited here; use a notebook for that.

Rows are never saved to disk. After a window reload the view offers **Run again**.

## Transactions

Each file has its own database session, so `BEGIN`, `SET` and temporary tables last from one run to the next. While a transaction is open, the results and the status bar show it, with **Commit** and **Roll back**. NexQL asks before it ends a transaction because you closed or disconnected the file. Closing the VS Code window ends all sessions without asking, and the server rolls back.

## Together with other SQL extensions

Other extensions keep their keys and suggestions in files that are not connected. In a connected file both can offer suggestions. If another extension also uses Ctrl+Enter, choose the one you want under *Keyboard Shortcuts*.

| Setting | Effect |
|---|---|
| `postgresExplorer.sqlFiles.enabled` | Turns all of this off |
| `postgresExplorer.sqlFiles.completions` | `bound` (connected files) or `off` |
| `postgresExplorer.sqlFiles.codeLens` | "Run" above each statement: `auto` (not when another SQL extension is installed), `on`, `off` |
| `postgresExplorer.sqlFiles.resultsLocation` | `panel` or `beside` |
| `postgresExplorer.sqlFiles.showStatusBar` | "NexQL: not connected" in the status bar |
