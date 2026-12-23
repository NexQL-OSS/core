# SQL intelligence (preview)

Turn on **`postgresExplorer.sqlIntelligence.enabled`** (off by default) to get hover and **Go to Definition** in SQL. It takes effect without a reload.

It works in NexQL notebook cells and in `.sql` files that you [connected](SQL_FILES.md). Other files are not read, and no query is sent for them.

## What you get

- **Hover** on a table or view: full name, kind, columns with type, nullability, primary and foreign keys, and comments. On a column: the same for that column. On a function or procedure: its signature, result type and comment.
- **Go to Definition** opens the object's DDL in the read-only SQL preview. On a CTE or alias it jumps to where the statement defines it.
- Aliases, CTE names, quoted identifiers, unquoted case folding and `search_path` are followed. Comments, strings and function bodies are ignored.

Diagnostics and rename are not included. They move to a later release.

## Limits

- The text is read by a heuristic, not a full parser. When a name is ambiguous or unclear, nothing is shown.
- Columns that come from a CTE or a sub-query have no hover.
- System objects (`pg_catalog`, `information_schema`) and temporary tables have no hover.
- `search_path` is the connection's default, or the last `SET search_path` above the cursor in the file or the notebook. A path set by running something else is not seen.
- Names come from the catalog that completion caches for two minutes, so a new object can take that long to appear.
- With overloaded functions, hover lists up to five and Go to Definition opens the first.
- Hover shows at most 40 columns.

## Cost

Nothing runs while you type: only a hover provider and a definition provider are registered, and completion is unchanged. A hover may load the catalog (the same query completion uses), then one small query per object, kept for two minutes. These queries never ask a question (for example about an SSH host key).

Measured on one Linux machine with local servers, PostgreSQL 12 to 19:

| With 1,000 tables | Time |
| --- | --- |
| First hover, catalog not loaded yet | 60–120 ms |
| Hover on another object, catalog loaded | 3–9 ms |
| Same hover again | under 1 ms |
| Indexing 1,000 tables and 20,000 columns, once per catalog load | 15–24 ms |
| Finding what a name means in a 14,000 character file | about 2 ms |

Network latency adds to the first two.

## Evaluation

Before building this, we tested [postgres-language-server](https://github.com/supabase-community/postgres-language-server) 0.28.2 (`@postgres-language-server/cli`, MIT or Apache-2.0). It was to be used only if every requirement below held.

| Requirement | Result |
| --- | --- |
| Binaries for win32-x64, linux-x64, linux-arm64, darwin-x64, darwin-arm64 | Met. All five are published (also linux-musl and win32-arm64). |
| Acceptable size | Met if downloaded per platform: 8.5–9.2 MB compressed, 27–32 MB unpacked. |
| No password in a config file | Met. It reads `PGPASSWORD` or `DATABASE_URL` from the environment. |
| Works through NexQL's connection, or offline from its schema cache | Not met. It opens its own connection to a host and port. NexQL's SSH tunnel is a stream inside the extension with no local port, and a short-lived IAM token would be fixed when the server starts. With `--disable-db` it only checks syntax; we found no option to give the native server a schema. |
| Notebook cells | Partly. It answered hover and diagnostics for `vscode-notebook-cell` documents. Each cell is a separate document. |
| Few false errors | Not met. See below. |
| Go to definition and rename | Not offered: the server announces neither. |

**False errors.** We wrote statements covering common and recent PostgreSQL syntax and kept the 43 that PostgreSQL 19.0 ran successfully. `check` reported **17 syntax errors in 11 of those 43 statements (26%)**, with and without a database connection, plus 2 lint warnings. The rejected statements used:

- `FETCH FIRST … ROWS WITH TIES` (PostgreSQL 13) and `COPY … WITH (FORMAT csv, HEADER)`
- PostgreSQL 18: virtual generated columns, `NOT ENFORCED`, `WITHOUT OVERLAPS`, `RETURNING WITH (OLD AS …, NEW AS …)`
- PostgreSQL 19: `IGNORE NULLS`, `ON CONFLICT … DO SELECT`, `REPACK`, `COPY … (FORMAT json)`, `FOR ALL SEQUENCES`

We also saw its background process still running about 20 seconds after the client process was killed.

So NexQL reads its own cached catalog instead and starts no process.
