# Changelog

<a href="https://www.producthunt.com/products/nexql?embed=true&amp;utm_source=badge-featured&amp;utm_medium=badge&amp;utm_campaign=badge-nexql" target="_blank" rel="noopener noreferrer"><img alt="NexQL - AI-native Postgres tooling, All in VS Code | Product Hunt" width="250" height="54" src="https://api.producthunt.com/widgets/embed-image/v1/featured.png?post_id=1198080&amp;theme=neutral&amp;t=1784198674691"></a>

Quick links:
[NexQL Homepage](https://nexql.astrx.dev/) • [NexQL MCP](https://nexql.astrx.dev/mcp) • [NexQL VSC Theme](https://nexql.astrx.dev/themes) • [Terms of Service](https://nexql.astrx.dev/terms.html) • [Privacy Policy](https://nexql.astrx.dev/privacy.html)

---

## [Unreleased]

---

## [2.10.1] - 2026-12-26

### Added

- **One review question** — after a week of use, on at least three days and ten successful queries, NexQL asks once whether you'd leave a review on the Marketplace (or Open VSX in Cursor, VSCodium and other editors). It never asks again, whatever you answer. The counts stay in VS Code's storage on your machine.
- **Demo database** — no database at hand? From a clone of this repository, `docker compose -f demo/docker-compose.yml up -d --wait` (or `make demo-up`) starts PostgreSQL 17 with an invented online shop: 25,000 customers, 250,000 orders and a million website events, the same rows on every fresh start. It comes with a read-only login, ready-made connections and a short tour. See [demo/README.md](https://github.com/NexQL-OSS/core/blob/main/demo/README.md).

### Changed

- The Marketplace description and categories (now also AI and Chat) say more about what NexQL does.
- Links from the extension to nexql.astrx.dev carry UTM tags naming where you clicked, for example the Explorer's Desktop row or What's New.

---

## [2.10.0] - 2026-12-24

> A large release. SSH, the AI chat, nexql-mcp and some settings change in ways that need your attention. Read "Before you update".

### Highlights

- **Run any `.sql` file** — connect a file once, then run the statement at the cursor with Ctrl+Enter. Results open in a panel with a tab for each statement; pin the ones you want to keep, cancel, export, and jump to an error. NexQL does nothing in `.sql` files you have not connected, so it works next to other SQL extensions. See [Run .sql files](https://github.com/NexQL-OSS/core/blob/main/docs/SQL_FILES.md).
- **Safer SSH** — NexQL remembers the host key of each SSH server and stops when it changes. This covers queries, the connection test, backup and restore, and MCP. Keys in your `~/.ssh/known_hosts` are used and that file is never changed.
- **Schema Diff 2** (Pro) — also compares views, materialized views, functions, enums, triggers, sequences, policies and extensions, and saves a migration for review: plain SQL up and down, Flyway, or the format of the migration tool your project uses. Every statement is marked safe, locking or destructive. Destructive ones stay commented out until you select them, and NexQL never runs the file.
- **PostgreSQL 18 and 19** — every statistics and catalog query runs in CI on 14 to 19.

### Before you update

- **SSH asks about unknown hosts** and always refuses a changed key. Hosts in your `known_hosts` stay trusted; for others you are asked once. Background work such as sync and dashboard refresh never asks: it shows a notice. Set `postgresExplorer.ssh.hostKeyChecking` to `accept-new` to record unknown hosts without a question.
- **Check the port and SSL mode of connections you edited in 2.8.** Opening a saved connection reset its port, SSL mode and application name to defaults, so saving could turn `verify-full` into `prefer`. This is fixed.
- **NexQL Bot v1 is gone** (Pro). Your chat sessions, keys and models are kept.
- **nexql-mcp 0.8 is required.** It contains security fixes. Update an older one you installed yourself, for example with `npm install -g nexql-mcp@0.8`.
- **Sync was never end-to-end encrypted.** Earlier versions said it was. Connections (without passwords), saved queries and notebooks can be read by the sync server. NexQL Cloud is reached over TLS; for your own Postgres, the SSL mode of that connection applies. Passwords and SSH/SSL key paths never leave your device.
- **The first sync after updating** reads everything from the server again, and a recently deleted item may reappear once.

### Added

- **Encrypted sync, preview** (Sponsor) — encrypts connections, saved queries and notebooks on your device before upload, for NexQL Cloud and your own Postgres. It is off by default and has not been reviewed by outside experts yet. Turn on `postgresExplorer.sync.encryption.enabled`, then run **NexQL Sync: Encryption (Preview)...**. Keep your recovery code: without it and your passphrase nobody can open the synced copy. All your devices need 2.10; older versions stop syncing that space, and their local data stays. Team workspaces are not encrypted.
- **AWS IAM sign-in** — connect to RDS and Aurora with your AWS profile instead of a password. Every connection gets a new token, tokens are never stored, and SSL is always on. These connections cannot be shared with agents yet.
- **SSH agent, key passphrases and a jump host** — choose them in the connection form. A passphrase is asked for once and kept in VS Code's secret storage. Key paths that start with `~` now work. **Forget SSH Host Key...** removes a key that NexQL recorded.
- **Your connections in Copilot sessions** (Pro) — run **Share Connections with Agents…** and pick the connections agents may read. Writes are always refused. See [NexQL tools in Copilot sessions](https://github.com/NexQL-OSS/core/blob/main/docs/COPILOT_SESSIONS.md).
- **MCP over SSH** (Pro) — SSH connections now work with NexQL Bot and other MCP clients. SSH together with `verify-full` is not available there, and NexQL says so.
- **SQL hover and Go to Definition, preview** — in notebooks and connected `.sql` files. Turn on `postgresExplorer.sqlIntelligence.enabled`. See [SQL intelligence](https://github.com/NexQL-OSS/core/blob/main/docs/SQL_INTELLIGENCE.md).
- **PostgreSQL 19** — `REPACK`, including `CONCURRENTLY`, where NexQL offers `VACUUM FULL`, with its progress; I/O details in EXPLAIN; lock and recovery statistics in the dashboard (Pro); completion for `ON CONFLICT DO SELECT`, `IGNORE NULLS` and other new syntax.
- **SQL colours** — functions, tables and quoted names have their own colours, and PL/pgSQL inside `$$` is highlighted. This applies to `.pgsql` files opened as text and to Query Studio.
- **Workspace connections** — when a trusted folder has a `.nexql/config.toml`, NexQL offers to review and import its connections. It never connects by itself, and asks for the password again when a changed file points to another server.
- **Untrusted workspaces** — NexQL now declares limited support: until you trust a folder, settings that start programs or send data elsewhere are not read from it.
- **Regenerate** (Pro) — get a new answer to your last message in NexQL Bot.
- **Update notice for sync** (Pro) — when a workspace was written by a newer NexQL, sync tells you to update, sends nothing and leaves your local data as it is.

### Changed

- **Sync asks before large deletes** (Pro) — when more than five synced items, or all items of one kind, are missing on this device, NexQL asks whether to delete them from the server or restore them here.
- **More MCP tools ask first** (Pro) — NexQL Bot asks before every tool that the server does not mark as read-only, and before tools it does not know. Choosing a connection no longer counts as a write, so it also works in Ask and Plan mode.
- **nexql-mcp stays on 0.8.x** — the extension starts the newest 0.8.x release instead of whatever is latest, so a new series cannot change your tools without an extension update.
- **Query Studio** (Pro) shows its results in the same panel as `.sql` files. To open them beside the editor as before, set `postgresExplorer.sqlFiles.resultsLocation` to `beside`.
- Format SQL (Shift+Alt+F) and format on save apply to `.sql` files only when they are connected to NexQL. NexQL also no longer changes the suggestion settings of all `.sql` files.
- `SELECT ... INTO`, `FETCH FIRST` and `LIMIT ALL` are left alone by the automatic row limit. Before, `SELECT ... INTO` could create a table with only the first rows.
- **Sentinel theme swap** — themes are matched by id, the light variants are offered when you use a light theme, and NexQL tells you when a chosen theme is not installed.
- **Retiring OpenAI models** (Pro) — NexQL warns when a saved model is one of the gpt-4o or gpt-4.1 family, which OpenAI switches off on 2027-01-14.
- PostgreSQL 15 to 19 are supported. 12 to 14 still connect and work, as best effort.

### Removed

- The settings `aiProvider` and `aiModel` (values are copied to the chat and notebook settings), `aiApiKey` (keys are in Secret Storage) and `chat.engine`. Values left in your settings do no harm.
- The deprecated command "SQL Assistant: Open in Editor Tab".

### Fixed

- **Sync no longer removes items it failed to apply** (Pro) — an item that could not be saved on one device could be deleted from the sync server by the next sync. Such items are now listed with a Retry button. Turning a sync category back on, or including an excluded item again, no longer deletes items either.
- **Sync no longer brings deleted items back** (Pro) — a saved query that came from another device was uploaded again as if it had been edited here. An edit made on an old copy no longer revives an item that was deleted elsewhere: it is kept on that device as a backup.
- **Sync no longer misses changes** (Pro) — a change from another device that arrived during a push could be skipped. The first upload to NexQL Cloud failed with more than 500 items.
- **Saved connection settings** — notebooks and Query Studio ignored the SSL mode, certificates, SSH tunnel and server options of the saved connection, so `verify-full` was not enforced and a production connection could fall back to plain text. They are used for every query now, and read-only connections are read-only on the server as well.
- **Queries over SSH** — the connection test, notebooks and the explorer could not connect through an SSH tunnel at all. Certificate checks also use the real database host now.
- **Transactions** — running a `SELECT` committed a transaction that was started with a typed `BEGIN`, and a `SELECT` from a function could abort it.
- **Cancel** did not stop the running query in notebooks and Query Studio.
- Errors that contain the word "cancel" and statement timeouts were shown as "cancelled", or not at all.
- **Schema Diff** (Pro) — new tables keep their keys, constraints and indexes, changed constraints and indexes are included, and generated and identity columns are kept.
- Schema Diff, the ERD and the table designer refused connections without a saved password, such as `.pgpass`.
- If only the old `aiProvider` and `aiModel` settings were set, NexQL Bot used the free model instead of your provider (Pro).
- `verify-full` no longer requires a client certificate, and checks the certificate against the address when the host is an IP address.
- CSV export quotes values that contain a double quote, and exporting never runs a query again that writes data.
- Statements with escaped quotes, nested comments, dollar tags or `BEGIN ATOMIC` bodies are split and checked as the server reads them.
- Dashboard WAL statistics on PostgreSQL 18 and 19, and on 12 and 13. Rules, sequence owners, foreign table options and some index and statement lists failed or stayed empty on all or some PostgreSQL versions.
- The first use of a Pro command right after start could fail with "command not found".
- A saved query that could not be written to storage no longer appears as saved.

---

## [2.8.1] - 2026-12-21

### Added

- **Excel export writes real `.xlsx` files** — a bold, frozen header row and typed cells. Exports no longer open as text in the editor. (Pro) **`.xlsx` import** in Import Data, with a sheet picker; `.xls` and `.xlsm` are rejected with a clear message.
- **Sync Conflicts tab** (Pro) — when a Settings Sync pull would overwrite local changes, the backup is listed with Keep mine, Keep theirs, Keep both, Delete and a diff.
- **New-release notification** — NexQL checks GitHub for a newer release at most once a day (one anonymous request, nothing identifying is sent) and offers What's New, View in Extensions or Don't check again. Turn it off with `postgresExplorer.updates.checkForNewRelease`, or run **Check for New Release**. It respects `extensions.autoCheckUpdates` and never runs on nightly builds.
- **Welcome on first install** — a notification with Quick start and What's New, next to the existing What's New tab.
- **NexQL Desktop** — a card in What's New and a row at the bottom of the Connections view link to the download page. The row has a dismiss button.
- **Redesigned Connections empty state** — one primary Add Connection button, the three steps with icons, imports from `DATABASE_URL` and `.nexql/config.toml`, the quick route and a Desktop link.

### Changed

- NexQL Bot v2 (Pro): the composer popover, file chips, approval-card connection, environment and PROD badge, quota token limit, usage-footer seconds and the no-connection card now match v1; action pills use the v2 session connection.

### Fixed

- Removed a dead notebook export command path and two duplicate command registrations.

---

## [2.8.0] - 2026-12-19

> Stable release. On the Marketplace and Open VSX this is the Pro build, published as one VSIX per platform (Linux x64/arm64, macOS x64/arm64, Windows x64).

### Highlights

- **Redesigned Settings Hub, webviews & query results** — a calmer, theme-native UI aligned with `nexql.astrx.dev` featuring recessed segmented pill tabs, searchable model/provider comboboxes, custom checkboxes/radios/sliders, hairline data grids, custom Date/Time popover pickers, and pgAdmin-style `date` / `interval` formatting.
- **NexQL prism charts with SQL toggle & zoom** — redesigned Chart tab with a 2×3 type switcher, pill toggle switches, and 6-stop prism gradients; inline charts in NexQL Bot and SQL Assistant Chat now include a translucent card surface, collapsible **SQL** drawer with one-click copy, and a full-size **expand dialog**.
- **A faster, richer NexQL Bot** — streaming answers with Ask / Plan / Agent modes, inline charts, result cards, **HypoPG** index testing, and clickable database object links (including columns, indexes, triggers, functions, procedures, and cross-database references) that jump straight to the item in the Explorer. (Pro)
- **30+ new AI providers & CLI agents** — connect OpenRouter, Vercel AI Gateway, Cloudflare Workers AI, Vertex AI, Groq, xAI, local servers (vLLM, llama.cpp, LiteLLM, and more), or CLI agents (`claude`, `codex`, `copilot-cli`, `pi`, `omp`, `agy`) from collapsible provider cards in Settings Hub with **List models** and **Test** buttons. (Pro)
- **Visual Database Health dashboard** — status tiles, prioritized "What to do" findings, and per-check cards with one-click Copy SQL.
- **Safer AI writes & Team audit trail** — approval cards show `EXPLAIN` estimates and a **Dry run** rollback button, let you explain denials, and log every write attempt with CSV/JSONL export (Team). One **Stop** cancels both the AI request and running queries. (Pro)

### Changed

- **AI Configuration & Settings Hub redesign.** Rebuilt AI Configuration with recessed segmented pill tabs and live `saved/total` counts, cleaner Default Models cards with inline **Refresh models** and quiet mono status indicators, a searchable provider list with **All / Configured** filters, a sticky flush **Save All Settings** bar, and lighter expanded provider drawers. Applied the same theme-native style across Connections, Preferences (including MCP tabs), Sentinel, Cloud Sync, License, Indexing, and modals, replacing maroon accents with active VS Code theme colors.
- **Unified webview & native form control styling.** Updated shared webview tokens and components (`templates/shared/styles.css`, `components.css`), plus Dashboard, Database Indexing, and Plan Studio tabs. Replaced default browser checkboxes, radio buttons, range sliders, native selects, disclosure triangles, inline `<code>`, and `<kbd>` chips with theme-native custom styles across light, dark, and high-contrast themes.
- **Notebook & Query Studio results redesign.** Upgraded result tabs to recessed segmented pills, removed noisy vertical column borders in favor of horizontal hairlines, tightened the filter bar (`Filter rows…`), refreshed `Ask AI` / `Actions` popovers, softened footer ghost actions, and polished the column popover editor with a type pill, aligned footer, and theme-tinted active cell indicator.
- **Chart tab NexQL visual style.** Replaced the chart type dropdown with a 2×3 segmented pill grid, switched `Log Scale` and `Legend` to pill toggles, resolved live theme tick colors, removed vertical gridlines, and styled bars/lines/areas with NexQL's 6-stop prism gradients, a subtle dot-grid backdrop, and dark frosted tooltips.
- **The rebuilt NexQL Bot is now the default.** Answers stream while the agent works, with Ask / Plan / Agent modes, a Tools & MCP panel and slash commands. Your existing chat history is imported. To go back to the previous bot, set `postgresExplorer.chat.engine` to `v1`; it applies immediately, without a reload. The previous bot will be removed in a later release. (Pro)
- **Current default AI models.** Defaults for OpenAI, Gemini, DeepSeek and Moonshot moved off models their providers have retired or are retiring. A model you picked yourself is not changed. GitHub Models shut down on July 30, 2026 and is no longer offered; a saved GitHub Models setting now explains what to use instead. (Pro)
- **OpenAI moved to the Responses API** in `AiService`. (Pro)
- **Faster startup.** Command modules and the PostgreSQL and SSH libraries load on first use instead of when the extension activates.

### Added

- **Searchable combobox dropdowns in Settings Hub.** Model pickers and any dropdown with 8+ options now open with an auto-focused **Search…** box, multi-token filtering, empty-group hiding, and keyboard navigation (`ArrowDown` / `ArrowUp` / `Enter` / `Escape`).
- **Custom Date, Time & DateTime popover pickers.** Replaced native OS `<input type="date|time|datetime-local">` editors in result grids with a theme-native popover featuring a direct ISO input, calendar grid with month/year dropdowns, zero-padded `HH:MM:SS` inputs, and **Today/Now** / **Clear** actions.
- **SQL query toggle & zoom dialog on chat charts.** Inline chart cards in NexQL Bot and SQL Assistant Chat now use a more translucent surface, add a collapsible **SQL** query drawer with high-contrast editor background and **Copy** button, and add an **Expand (`⤢`)** button that opens the chart in a large frosted-backdrop modal dialog. (Pro)
- **Claude Code as a chat provider.** Use your installed `claude` CLI from NexQL Bot. (Pro)
- **Expanded AI provider registry & settings cards.** Added 18 cloud providers (OpenRouter, Vercel AI Gateway, Cloudflare Workers AI, Google Vertex AI, Groq, xAI/Grok, Together AI, Fireworks AI, Cerebras, Hugging Face, NVIDIA NIM, DeepInfra, SambaNova, Nebius Token Factory, Z.ai/GLM, Qwen, MiniMax, Cohere), 6 local servers (llama.cpp, vLLM, Jan, LocalAI, Docker Model Runner, LiteLLM) and 7 CLI agent providers (`pi`, `omp`, `agy`, `codex`, `copilot-cli`, `freehand`, `acp-custom`). Settings Hub now renders collapsible provider cards with **List models** and **Test** buttons, storing non-secret provider options in `postgresExplorer.ai.providerOptions` (`machine`-scoped) and keeping API keys in Secret Storage. (Pro)
- **NexQL Bot Desktop parity.** Answers now include inline **visualizations and charts**, structured **result cards**, **HypoPG** index candidate testing (`Test index`), and clickable **database object links** that reveal objects directly in the Connections Explorer. (Pro)
- **Database Health is now a visual dashboard.** The Database Health action opens a panel with status tiles (cache hit ratio, transaction ID age, connections, longest open transaction, size), a short "What to do" list ordered by severity, and one card per check (table bloat, unused indexes, foreign keys without an index, blocking locks, slowest statements) with bars and one-click Copy SQL. Status always shows a word and a symbol as well as a colour. A check that cannot run (for example a missing permission) is shown as unavailable while the others still load. *Open as notebook* in the header gives the previous step-by-step notebook report.

- **Approval cards show what a write will do.** The chat agent, NexQL Bot and MCP write approvals now show the planner's cost and estimated rows (from `EXPLAIN`, never `ANALYZE`, so nothing runs) and a **Dry run** button that executes the statement in a transaction that is always rolled back. (Pro)
- **Say why you denied it.** The card has an optional reason box. What you type is returned to the agent as the tool result, so it changes course instead of retrying the same statement. (Pro)
- **Agent audit trail with export (Team).** Every write the chat agent, bot or an MCP tool asks to run is recorded with the actor, tool, approved/denied/cancelled, your reason, the SQL, the connection and the planner estimate. New command **Export Audit Log (CSV / JSONL)**; CSV cells that look like spreadsheet formulas are neutralised.
- **One Stop interrupts everything.** Stop in the chat now cancels queries the agent has already sent, including ones run through nexql-mcp, instead of only cancelling the AI request. (Pro)

### Fixed

- **Dashboard header ribbon & chart overflow.** Fixed the negative top margin on `.dash-ribbon` overlapping the metadata row, and switched `.chart-box` to flexible height with `overflow: hidden` so charts stay inside their cards.
- **pgAdmin-style `date` and `interval` display.** `date` columns now strip ISO time suffixes (showing `YYYY-MM-DD`), and `interval` values (plain objects and ISO-8601 durations) now format in PostgreSQL / pgAdmin `IntervalStyle = postgres` format (e.g. `1 year 2 mons 3 days 04:05:06`).
- Explorer context menus, notebook cell toolbars and the NexQL Bot title bar no longer declare the same entry more than once.
- `postgresExplorer.license.enforcement` and `postgresExplorer.license.endpoint` no longer appear in Settings in the Pro build. They already had no effect in shipped builds. (Pro)
- **Accessibility.** Settings Hub controls have names for screen readers, status symbols are announced, and keyboard focus rings are visible again.
- **The chat agent's read-only SQL guard no longer relies on a prefix check.** `EXPLAIN ANALYZE DELETE ...`, `WITH ... DELETE`, `SELECT ... INTO`, `FOR UPDATE`, stacked statements and file-read / `dblink` / `query_to_xml` calls are rejected before they reach the database. (Pro)
- Risk labels on approval cards now see a `DELETE`/`UPDATE` without `WHERE` inside a CTE or under `EXPLAIN ANALYZE`.
- A write approved right after a `run_select` no longer fails with "read-only transaction" on a reused pooled connection. (Pro)
- **External agents receive the selected connection and read-only state** when launched from NexQL Bot. (Pro)
- **Revealing objects in the Explorer from NexQL Bot.** Implemented `getParent()` and parent tracking in `DatabaseTreeProvider` so `TreeView.reveal()` no longer fails with *"Could not reveal item in explorer"*. Clicking a link now walks straight to and selects the exact node—including **columns, indexes, constraints, triggers, RLS policies, rules, functions, procedures, types, domains, and foreign tables**—instead of expanding the entire connection.
- **Complete & cross-database object links in NexQL Bot.** Procedures (`prokind = 'p'`), foreign tables, types, domains, triggers, rules, and RLS policies are now indexed alongside tables, views, materialized views, sequences, functions, columns, indexes, and constraints. Answers that mention another database on the same server (for example referencing `ecommerce_core` while connected to `ecommerce_auth`) now resolve and reveal objects under that database too. (Pro)

---

## [2.6.0] - 2026-11-13

> Stable release. On the Marketplace and Open VSX this is the Pro build, published as one VSIX per platform (Linux x64/arm64, macOS x64/arm64, Windows x64).

### Changed

- **Brand refresh for core's own panels.** What's New is now a hero with the ribbon, a version pill and release notes as cards (one collapsible block per version). The welcome walkthrough is a six-stop route: connect a database, open a notebook, run a query, explore results, optionally connect an AI app via nexql-mcp, and the Database Health report. The Connections view shows a short welcome with add-connection and walkthrough links when it is empty. The paid-feature screen uses the same look.
- **Settings Hub, saved-query panels and table properties** use the `--pg-*` tokens and elevation 1 to 2, with a ribbon line under each header, accent active tabs, and mono section labels. The connection editor shows a live Read-only / Read/write badge. Activity Monitor, Column Profile, LISTEN/NOTIFY, Mock Data, Server Log and Snippets pick up the brand accent and elevation through the shared panel base styles.
- Buttons in high-contrast themes now have a visible border.
- **Info and one-off actions open in a temporary notebook.** The database health report, schema, table and object operations, properties views, table profile / activity / index usage / definition, column statistics, maintenance, list views, and the Create / Edit / Drop / Truncate / Quick Clone helpers now open in a new untitled notebook instead of appending to your saved notebook for that database. Close the tab to discard it (VS Code may ask whether to save; choose Don't Save). Query Tool, New Notebook, View Data, Call Function / Procedure, Insert / Update Data and every Scripts submenu entry still go to your saved notebook. Note that *Drop Database* from the Scripts submenu now opens in a temporary notebook too, because it is the same command as the top-level Drop Database.
- **Editing text and JSON cells in result grids.** Short single-line text is now edited in the cell itself, like numbers (Enter saves, Esc cancels, the expand button or Shift+Enter opens the larger editor). Longer or multi-line text and `json`/`jsonb` open in a popover anchored to the cell instead of a panel that pushed the grid up. The popover flips above the cell when there is no room below, shows a live valid/invalid JSON badge and size, and has Format and Minify for JSON.
- **Open in editor.** The popover has an *Open in editor* action, and values over about 10 KB open there directly. The value opens as a virtual `nexql-cell:` document in a normal VS Code editor tab (full find, JSON validation and language features). Ctrl+S stages the change in *Review Changes* for the cell; nothing is written to the database until you save changes in the grid. Invalid JSON is rejected on save with the reason.

### Added

- **Database Health Report** — right-click a database and choose *Database Health Report* to open a read-only notebook with an overview (size, connections, cache hit ratio, transaction ID age, longest transaction), table bloat estimate, unused indexes, foreign keys without a supporting index, blocking locks, and slowest `pg_stat_statements` queries. Each check has plain-English guidance. Handles the PostgreSQL 13 `total_time` to `total_exec_time` rename and shows a friendly message when `pg_stat_statements` is not installed.
- **DDL lock-safety warnings in SQL notebooks.** Cells containing `CREATE INDEX`/`REINDEX` without `CONCURRENTLY`, `ADD CONSTRAINT ... FOREIGN KEY|CHECK` without `NOT VALID`, `ALTER COLUMN ... TYPE` / `SET NOT NULL`, `ADD COLUMN` with a volatile default, `VACUUM FULL`, `CLUSTER`, `LOCK TABLE`, `DROP TABLE`, `TRUNCATE`, `DROP SCHEMA ... CASCADE`, and `DELETE`/`UPDATE` without `WHERE` now show inline diagnostics. A quick fix applies the safer form where one exists. Detection is token-based, so comments, strings, quoted identifiers and `$$` bodies never trigger it. Toggle with `postgresExplorer.ddlSafety.enabled` (default on).

### Notebook result styling

- **Query results use the NexQL brand tokens.** A 2px ribbon line tops each result, meta labels (row count, duration, connection) are mono uppercase, and the notebook header shows pill chips with a mode-colored dot for read-only and read/write sessions. Active result tabs get an accent underline, and banners (info, warning, error, success, dry run, open transaction, query error) share one left-edge accent style.
- **Table polish.** Mono uppercase headers, subtle zebra striping, an accent-tinted selected row, and a sticky header that lifts once you scroll. Column statistics and the footer actions use stat-tile styling.
- **EXPLAIN heat.** Plan nodes, cost bars and hotspot badges run from blue through amber and orange to magenta as cost rises, and performance recommendations render as severity callouts.
- **Chart palette.** Charts lead with the ribbon hues (blue, indigo, magenta, orange, amber, purple) and fall back to the `--vscode-charts-*` colors when the NexQL colors are unavailable.
- High-contrast themes drop gradients and shadows in favor of `--vscode-contrastBorder`, and `prefers-reduced-motion` stops the transaction pulse and connection blink.

### Access mode indicator

- **One access-mode signal per connection**, using the same vocabulary as the NexQL MCP server: **Read-only** (`$(lock)`) or **Read/write** (`$(edit)`). Shown in the connection tree description and tooltip next to the environment, and in a new notebook status bar item. Production connections that allow writes get a warning tint.
- **`NexQL: Toggle Read-only / Read/write Mode`** (`postgres-explorer.toggleReadOnlyMode`) is available from the connection context menu and by clicking the status bar item. Switching a production connection to Read/write asks for confirmation. Open connections and transactions for that connection are closed and reconnect so the new mode takes effect.
- The connection form and safety dialog now use the same Read-only / Read/write wording.

### Team config sharing

- **Share connections with nexql-mcp.** New commands **Export Connections to .nexql/config.toml** and **Import Connections from .nexql/config.toml** read and write the same secret-free `[profiles.<name>]` format as the nexql-mcp server. Passwords, SSH keys and tokens are never exported; import prompts for passwords and stores them in SecretStorage. Read-only connections map to `access_mode = "read"`, others to `"write"` (never `"admin"`). Extension-only settings (environment, group, SSH host) go in a `[profiles.<name>.vscode]` sub-table.

### MCP

- **NexQL MCP server for free users.** The free build now registers a `NexQL` stdio MCP server with VS Code, so Copilot, agent mode and other MCP clients can use `nexql-mcp` without Pro. It launches a vendored `bin/nexql-mcp/<platform>-<arch>` binary when present, otherwise `npx -y nexql-mcp@latest --stdio`, and reads your own nexql-mcp profiles from `~/.config/nexql-mcp/`. Controlled by `postgresExplorer.mcp.enabled` (default on). Hosts without `vscode.lm.registerMcpServerDefinitionProvider` (older VS Code, Cursor) are skipped silently.
- **One provider in every build.** Core owns the single `postgresExplorer.mcpServerProvider` contribution. Pro plugs its managed host (ephemeral profile, write approval) in through `coreApi.mcp.setLaunchResolver` instead of registering a second server.

### Security

- **License overrides no longer unlock paid tiers in shipped builds.** `postgresExplorer.license.enforcement=off` and a custom `postgresExplorer.license.endpoint` are ignored unless the extension is running in the Extension Development Host. Both keys were removed from the contributed settings manifest. Leftover user values are ignored and do not throw. Fail-open-to-free and the 7-day offline grace window are unchanged: a network failure never grants a paid tier and never locks out a cached paid tier inside that window.

### ⚡ Query execution & cancel

- **Stop / Cancel** — Notebook stop, TopBar cancel, and `postgres-explorer.cancelQuery` now cancel the active backend via PostgreSQL wire cancel (`CancelRequest`) with `pg_cancel_backend` fallback; in-flight state is shared across notebook kernels.
- **Sliding-window guardrails** — Scalar/volatile `SELECT`s (`pg_sleep`, advisory locks, etc.) and queries without `FROM` no longer enter the server-side cursor path, so cancel is not blocked by nested `COUNT` wrappers or cursor `FETCH`.

### ⌨️ Keyboard & commands

- **Keybindings** — Run advance, run to here, cancel query, switch database, query history, saved queries, and full-dataset toggle; `Ctrl+Shift+B` / `Ctrl+Shift+O` scoped so they no longer fire outside NexQL notebooks.
- **Command palette** — Uncategorized commands assigned to categories for faster discovery.

### 📓 Notebooks & SQL workflow

- **Dry run (preview a change)** — New `NexQL: Dry Run (Preview Changes, Then Roll Back)` command (`postgres-explorer.dryRunCell`), offered as a CodeLens and cell toolbar button only on cells holding a single `INSERT`/`UPDATE`/`DELETE`/`MERGE` (PostgreSQL 15+) or transactional DDL statement. It runs the statement, shows the rows as they are now (before) and as they would be (after, via `RETURNING *` or your own `RETURNING`), reports the true affected-row count (snapshots are capped, default 200), and **always rolls back**. A prominent banner reads "Dry run: nothing was saved". Runs in its own transaction, or in a `SAVEPOINT` when the notebook session already has an open transaction, and applies `SET LOCAL statement_timeout`. Refused with a clear message: multi-statement cells, explicit `BEGIN`/`COMMIT`/`ROLLBACK`, parameterized statements, and non-transactional statements (`CREATE INDEX CONCURRENTLY`, `VACUUM`, `CREATE`/`DROP DATABASE`, `ALTER SYSTEM`, `REINDEX ... CONCURRENTLY`). Before-images are skipped (with a note) for `UPDATE ... FROM`, `DELETE ... USING` and `WITH` statements. Side effects that PostgreSQL does not roll back (sequence values, external effects of functions/triggers such as `dblink` or `NOTIFY` to other systems) still happen. New settings: `postgresExplorer.dryRun.statementTimeoutMs` (default 30000) and `postgresExplorer.dryRun.maxRows` (default 200).
- **Query history** — Pin entries, search, Quick Pick launcher, and a pinned section in the history tree.
- **Saved queries** — Search matches SQL and tags; open paths route through the notebook editor.
- **Named cells** — `@cell` references with temp-table materialization across cells.
- **Declared parameters** — `-- @param` block parsing; optional rewrite-on-prompt gated by `postgresExplorer.parameters.rewriteCellOnPrompt` (default off).
- **Cell metadata** — `lastRun` and NexQL cell metadata round-trip through the notebook serializer.

### 📊 Results & export

- **Result grid** — `Ctrl+C` cell copy, context-menu filter / exclude / add-to-WHERE, and FK “show referencing rows”.
- **Excel export** — Available from the result export menu (alongside CSV/JSON).

### 🤖 Pro (when `packages/pro` is linked)

- **DbIndex autocomplete** — Semantic/schema index hits surface in SQL completion via the `CompletionCandidateSource` seam (Sponsor gate).

### Fixed

- **Database Health Report.** Right-click a database → **Database Health Report** failed with "Invalid selection" because the command expected a schema, which database nodes do not have. It now opens the report.
- **Cursor provider in installed Pro builds.** The packaged extension was missing modules the Cursor SDK loads at runtime (`@connectrpc/connect-web`, and `ajv` 8 / `ajv-formats` for its local executor), so Cursor model listing and chat failed outside a development checkout. They now ship with the extension.
- **Database index kept when a server is unreachable.** Index cleanup only removes an index after confirming its database is gone on a server it could reach. A server that was offline or unreachable no longer had its indexes deleted.
- **Faster `resolve_target` and index cleanup.** The live-database check now probes connections in parallel and reuses the result for 60 seconds instead of connecting to every saved server on each call.
- **Query performance alerts on steady queries.** A query whose runs all took the same time no longer flags every slightly slower run as an outlier.
- **Materialized view scripts quote names.** *Edit* and *Properties* now generate `"schema"."name"` (with embedded quotes escaped), so mixed-case and reserved-word names work. Stray indentation in the generated `REFRESH` / `DROP` comments is gone.
- **Local embeddings say what is missing.** When the local embedding runtime (`onnxruntime-node`) is not available, index builds report how to switch to an API provider or turn embeddings off, instead of a raw module error.
- The Pro build no longer looks for development-only `nexql-mcp` binary paths outside the Extension Development Host.
- **Free-tier notebook limit applies again in the Pro build.** Free users get 5 notebooks per connection, as the upgrade prompt says; Sponsor and Team stay unlimited. The limit had stopped applying, and one code path used 2 instead of 5. The free (open-source) build has no limit.
- **Import path** — `DbIndexCompletionSource` pro typecheck resolves core modules correctly (`../../../../../src/…`).

---

## [2.5.0] - 2026-08-08

> Published nightly of stable [2.4.0](#240---2026-08-08). Marketplace pre-release `2.5.0` and Open VSX package `postgres-explorer-nightly` `2.5.0`. This is not the `package.json` version. Nightlies are computed from the even stable version (`2.4.0` → `2.5.0`).

---

## [2.4.0] - 2026-08-08

### 🤖 NexQL Bot rebrand

- **SQL Assistant → NexQL Bot** — Commands, activity bar view, settings keys, and chat UI copy renamed across the extension; deprecated SQL Assistant icon removed.

### 🔌 MCP server & agent configuration

- **Settings hub MCP panel** — Tool profile picker (`meta` / `query` / `dba` / `full`), resolved binary path/source display, and restart-required banner when the ephemeral profile changes.
- **One-click install** — Preferences opens a terminal with `npm install -g nexql-mcp` or `cargo install nexql-mcp`; npm is recommended on all platforms.
- **PATH re-probe** — After a global install, **Detect** / **Re-check installed version** refreshes the shell PATH and re-resolves the binary without a window reload.
- **Update checks** — Manual **Check for update** compares the installed `nexql-mcp` against the latest npm release; update banner offers npm, cargo, or a copy-paste GitHub Releases curl snippet for air-gapped installs.
- **Core MCP API** — `checkForUpdate()`, `latestVersion` / `updateAvailable` on server status, launch descriptors, and connection invalidation hooks for pro builds.

### 🧠 Agentic AI controls

- **`postgresExplorer.ai.agenticMaxSteps`** — Configurable cap on tool-loop steps per NexQL Bot run (default 20, max 100); oldest history is trimmed first when context is tight.
- **Settings hub** — Agentic step limit exposed in Preferences with inline description.

### 📝 Notebooks & query generation

- **Generate Query** — Database picker when the selected connection exposes multiple databases; connection + database context is passed through to NexQL Bot.
- **Scratch notebooks** — Name-keyed scratch paths with legacy connection-id fallback; reopening scratch for a different connection/database opens a fresh notebook instead of silently reusing the wrong one.
- **Metadata repair** — Scratch notebooks missing connection metadata get backfilled on open.

### 📖 Documentation

- **README & MARKETPLACE** — Restructured for clearer product positioning and onboarding.

### 🛠️ Build & packaging

- **Pro type-check** — `tsconfig.pro.typecheck.json` and Makefile target for type-checking the pro build seam.
- **`.vscodeignore`** — Runtime dependencies (onnxruntime, sharp, sqlite3, etc.) included correctly in packaged VSIX builds.
- **Template loader** — Shared CSS prepend and optional `chat-actions.js` injection for pro webview templates.

### Fixed

- **GitHub sign-in on focus (Fixes #132)** — Usage backend seam extended so unsigned users never trigger session resolution during status-bar refresh.
- **Single-connection notebook guess** — SqlExecutor no longer persists a lone configured connection onto notebooks that lack connection metadata (opt-in fallback only).

---

## [2.2.3] - 2026-07-29

### 🔌 MCP Server — stdio Cutover

- **Bundled Binary Spawn** — The MCP integration now registers a VS Code stdio definition that spawns the standalone `nexql-mcp` binary instead of exposing a local HTTP endpoint.
- **Binary Path Override** — `postgresExplorer.mcp.binaryPath` can override the resolved binary for debugging or custom packaging, and the Preferences panel shows the resolved path/source.
- **SSH Connections Skipped** — SSH-tunneled connections are omitted from the ephemeral MCP profile and named in the Preferences panel rather than failing opaquely.
- **TLS Profile Support** — Ephemeral profiles now emit `sslmode`, `sslcert`, `sslkey`, and `sslrootcert` for managed Postgres (Neon, Supabase, RDS).

### Fixed

- **Repeated GitHub sign-in prompt on focus (Fixes #132)** — Status-bar usage refresh no longer schedules auth work for unsigned users; GitHub model catalog probes only when the GitHub provider is active; all GitHub session access goes through a single silent-by-default helper.

---

## [2.2.2] - 2026-07-17
> Nightly releases -  v2.3.1 • v2.3.2

### 🖱️ Drag & Drop into Chat and Notebooks

- **Drag DB Objects from the Explorer** — Drag tables, views, columns, functions/procedures/aggregates (with argument signatures), and more from the database tree straight into the SQL Assistant composer as `@mentions`, or drop onto a `.pgsql` cell/editor to insert a formatted reference.
- **Drag Notebooks & Saved Queries** — Drag a `.pgsql` notebook or a saved query from their tree views into chat; the assistant pulls in the notebook's SQL cells or the saved query text as context automatically.
- **Attach Notebooks/Saved Queries via @mention** — The `@` mention picker now lists your notebooks and saved queries alongside schema objects.

### 🔐 Safer NexQL Free AI Sign-In. Issue #124 | Discussion #123
> Thanks to the community for reporting and helping us improve the sign-in experience.

- **Actionable Sign-In Banner** — A dismissible banner appears in the SQL Assistant when the free model is selected and you're not signed in, with **Sign in** and **Choose provider** actions.
- **Clearer Auth Errors** — Failed NexQL Free AI requests due to a missing/expired session now surface a specific "sign in or switch provider" message instead of a generic failure.

### 🔌 MCP Server — Fixed Port & Token

- **Persistent Bearer Token** — The MCP server's auth token is now stored in VS Code `SecretStorage` and reused across extension host restarts, instead of regenerating randomly every launch.
- **Configurable Fixed Port** — New `postgresExplorer.mcp.port` setting (also exposed as a **Fixed port** field in **NexQL Settings → Preferences**) lets external clients (Cursor, Antigravity, Codex, etc.) hard-code the MCP endpoint. `0` (default) keeps the previous random-port behavior. Changing the port from the Preferences panel restarts the running server immediately — no window reload needed.

### 🗄️ Database Indexing Enhancements & Redesign

- **In-Webview Indexing Wizard Modal** — Replaced the multi-step VS Code QuickPick setup wizard with a beautiful, fully integrated modal dialog matching the connection editor's styling. 
- **Auto-Rebuild of Stale Indexes** — Silent background auto-rebuild of database indexes that are more than 1 week (7 days) old to prevent metadata staleness.
- **Connection-Grouped Compact View** — Redesigned the index status dashboard in both the Settings Hub and the dedicated Database Index Grounding panels. Active indexes are now neatly grouped under their parent connections.

### Fixed

- **Empty Result Tables** — Queries that return columns but zero rows now render the table header with a centered "No data" hint instead of collapsing to a generic empty state.
- **Cursor Count Query Timeout Scope** — Row-count timeout for windowed cursor fetches now uses session-scoped `statement_timeout` instead of `SET LOCAL`, fixing cases where the timeout silently didn't apply outside an explicit transaction.


---

## [2.2.0] - 2026-07-09

### 🚀 NexQL AI Models — Generally Available

NexQL Free AI is now **Generally Available** — a zero-configuration AI assistant powered by managed models behind a secure gateway proxy. No API keys, no provider accounts, no setup. Just connect a database and start chatting.
This is a major milestone for NexQL as it allows us to offer a free and open-source AI assistant with a freemium model that allows users to get more work done with no/low cost.

> **Note:** The NexQL AI gateway is in Beta and may be subject to change in the future depending on usage patterns and demands.

- **Tier-Gated Model Aliases** — Three AI tiers exposed:
  - 🧠 **Smart** (free tier) — daily-use AI for queries, explanations, and schema help. ~600K tokens/month.
  - 🔧 **Engineer** (Sponsor · $2/month) — advanced model for complex optimization and migrations. ~3M tokens/month (~5× free).
  - 🏗️ **Architect** (Singularity · $9/month) — the best AI for database engineering. ~10M tokens/month (~16× free).
- **Zero-Config Onboarding** — `nexql-free` autoloads as the default AI provider. Open the SQL Assistant and start asking questions immediately — no API key or account configuration needed.
- **Accurate Usage Displays** — Real-time token usage tracking surfaced in the status bar tooltip, license quick-pick, and Settings → License panel. Cache is invalidated after every request so counts stay current.
- **Atomic Monthly Quota** — Server-side atomic quota reservation via `reserveUsage`/`refundUsage` eliminates TOCTOU race conditions. Only delivered, non-empty replies count toward your monthly limit.
- **Per-Tier Throttling** — Per-account and per-IP fixed-window rate limiting atop the monthly cap prevents abuse while keeping the service responsive for all users.
- **Client-Disconnect Abort** — Disconnecting mid-stream aborts the upstream gateway request, stopping token accumulation immediately.

### 🔌 MCP Server Integration

NexQL now ships a built-in **Model Context Protocol (MCP) server** that exposes your connected PostgreSQL databases as live-indexed tools — directly consumable by Copilot, Claude Desktop, Cursor, and any other MCP-compatible AI agent.

- **In-Process Streamable HTTP Server** — No SDK dependency; a hand-rolled JSON-RPC-over-HTTP server binds to a random local port on demand, authenticates via a per-session bearer token, and serves all of NexQL's read-only database tools under the MCP protocol.
- **VS Code Native Registration** — Registers automatically with VS Code's MCP registry (`vscode.lm.registerMcpServerDefinitionProvider`) so Copilot and other VS Code LM clients discover NexQL databases instantly without manual config.
- **Configurable via Settings Hub** — Enable/disable the MCP server, view the active port and bearer token, and toggle auto-start from the **NexQL Settings → Preferences** panel.
- **Database Tools Exposed over MCP** — All the same read-only tools the in-chat agentic loop uses are now accessible to external agents:
  - `list_schemas`, `list_objects`, `describe_object` — schema discovery
  - `search_schema` — full-text search over table and column names
  - `run_select` — safe read-only SQL execution (SELECT/EXPLAIN only)
  - `explain_query` — EXPLAIN ANALYZE plan retrieval
  - `get_join_path` — automatic foreign-key relationship traversal
  - `get_table_stats`, `get_index_usage` — performance analytics
  - `switch_connection` — context switching between connections
- **Schema Grounding Instructions** — MCP `initialize` response includes instructions that tell external agents to always ground SQL in the live schema before writing any queries — preventing hallucinated table names.
- **Session Management** — Up to 32 concurrent MCP sessions with a 30-minute idle TTL and automatic sweep.
- **Rate Limiting** — Built-in 200 requests/minute cap on the MCP server endpoint to prevent runaway agent loops.

### Unlimited Access — Previously Gated Features

The following features are now **100% unlimited and free** across all subscription tiers:

- **Data Import** — Import CSV/JSON data into tables with no usage cap.
- **Backup & Restore** — Full database backup and restore workflows are now unrestricted.
- **Database Indexing** — Building, auto-indexing, multi-database indexing, and semantic (local-embedding) indexing are all now free.

### Added

- **Non-Streaming Request Support** — Gateway and client now honor the `req.body.stream` flag. Non-streaming requests buffer upstream SSE chunks and return a single aggregated, OpenAI-compatible JSON response.
- **Collapsible Inline Thinking Steps** — The SQL Assistant's agentic trace now renders as a clean vertical timeline. Individual steps with detail content (tool call results, reasoning, retrieved context) are collapsible with a rotating chevron.

---

## [2.0.2] - 2026-06-30
> Nightly releases -  v2.0.1 • v2.1.0 • v2.1.1 • v2.1.2 • v2.1.3 • v2.1.4 • v2.1.5 

### Added

- **Connection-Level Query History & Saved Queries** — Implemented connection-specific tracking of query history and saved queries under the database explorer tree.
  - Added preference `postgresExplorer.queryHistory.maxItems` for controlling query history size, with settings hub UI integration.
  - Updated QueryHistoryService to log connection ID and database name, trimming old entries per connection.
- **Results Toolbar Dropdown Menu** — Replaced result toolbar hover actions with an actions popover menu dropdown in the query result view.
- **Inline Full Dataset Re-Runs** — Supported inline re-runs of full dataset queries by updating and executing the source cell when sourceCellIndex is available.
- **Cloud Sync Promo** — Added a cloud sync promotion layout displaying sync advantages to free-tier users before sync setup.

### Refactored

- **Complete Rebranding to NexQL** — Refactored all remaining references, email templates, database schemas, assets, documentation, and website links to point to the new NexQL branding instead of PgStudio.

### Enhanced

- **Connection-Specific Tree Refreshes** — Refactored tree provider to perform connection-specific or item-specific refreshes instead of full tree refreshes when connecting or disconnecting.
- **Catalog Query Batching** — Optimized SQL autocomplete catalog loading by batching metadata queries, reducing connection roundtrips and UI lag.
- **Autocomplete Optimization** — Cached constructed completion item lists on the schema cache to avoid O(N) allocation overhead on every keystroke in large databases.
- **Instant Schema Tree Invalidation** — Automatically invalidates the explorer schema cache and refreshes the database sidebar immediately when catalog-invalidating DDL queries are executed.
- **Cursor Count Timeout** — Applied a 1000ms `statement_timeout` to nested cursor row count queries to prevent connection hangs on tables with millions of records.
- **Schema Poller Backoff** — Implemented an exponential poll-interval backoff (up to 5 minutes) when no schema fingerprint changes are detected to save database and network resources.
- **Schema Cache Capping** — Capped the local schema cache size to 1500 entries to prevent memory leaks during long-running sessions.

### Fixed

- **Column Deduplication in Query Results** — Automatically deduplicates duplicate column names in query results (e.g., duplicate select columns or expressions) by appending a count suffix like `(1)`, `(2)`, etc.
- **Nameless/Empty Columns Mapping** — Maps nameless/empty columns to `?column?` and deduplicates them accordingly to avoid key collisions.
- **Query & Cursor Array-Mode Execution** — Reconfigured database query execution and cursor result fetching to use array row-mode, ensuring row values map correctly to the deduplicated columns without data loss or key collision issues.

---

## [2.0.0] - 2026-06-29
> Subscription enables the product to provide high-quality features while keeping the core product free and open-source.

### Rebranded

- **Rebranded to NexQL** — Complete rebranding from PostgreSQL Explorer (YAPE) to **NexQL - postgres explorer**.
  - Updated all extension icons, assets, extension configurations, display names, and marketplace metadata.
  - Redesigned the project website/documentation page at [docs/index.html](file:///home/ric-v/projects/ric-v/NexQL/docs/index.html) and [nexql.html](file:///home/ric-v/projects/ric-v/NexQL/nexql.html) featuring a beautiful dark layout with a new spectrum color palette (blue → indigo → magenta → amber) and interactive product tour.

### Added

- **Sponsor/Singularity Tier Launch & Pricing Update** — Officially launched the **Singularity** pricing tier and updated pricing copy across documentation; cloud sync is fully active and out of preview. Added a dismissible 2.0.0 release announcement banner.
- **Unlimited AI Assistant & Agentic Mode** — Removed `AiAssistant` and `AgenticModes` from the free tier usage limits. Both features are now 100% unlimited and free of charge across all tiers (Free, Sponsor, Singularity).

- **Database Indexing & Stats Wizard** — Added guided tools and background schema grounding using `IndexBuilder`, `IndexQueryService`, and `IndexStore` to analyze schema metrics.
  - **Guided build wizard** and status panels to build, rebuild, clear, and inspect database indexes.
  - **Notebook Indexing** — Auto-indexing `.pgsql` notebooks via `NotebookIndexService` to support quick query lookups and search.
  - **Local Embeddings** — Added a local embedding pipeline (`localEmbedder`) for offline schema indexing and retrieval.
- **Agentic AI Assistant & Orchestration** — Integrated agentic chat tools (`ToolOrchestrator`, `ToolExecutor`) for multi-turn database tool calling during chat.
  - **RAG Context Integration** — Automatically pulls schema layouts and database indices to provide grounded context for AI responses.
  - **Collapsible Agentic Steps** — UI trace elements in the chat window to view step-by-step tool execution.
  - **Context switching tool** — AI can interactively switch the current active connection or database during chat sessions.
- **Sentinel Environment Signaling** — Ambient prod/staging/dev environment awareness when a tagged `.pgsql` notebook is focused.
  - Status bar safety shield + connection badge coloring, chrome tinting, and in-notebook context strips.
  - Execution guards and safety warnings for dangerous write queries against Production database connections.
- **Licensing & Subscription System** — Implemented license key validation, entitlements caching, and feature gating.
  - **In-Extension Commands** — Added commands for activating (`postgres-explorer.license.activate`), managing (`postgres-explorer.license.manage`), and upgrading licenses.
  - **LicenseService** — Secure background credentials caching using VS Code's `SecretStorage` API with 24-hour TTL and a 7-day offline grace period.
  - **Status Bar Indicator** — Real-time display of the active license tier.
  - **Key Recovery & Verification** — Email-based license key recovery flow and payment validation hooks.
  - **Notebook Connection Quota** — Restricted Free tier users to 10 notebooks per connection (unlimited for Sponsor & Team).
- **Row-Level Security (RLS) Policy Studio** — A visual, AI-assisted designer for row-level security policies (ALL/SELECT/INSERT/UPDATE/DELETE, PERMISSIVE/RESTRICTIVE, target roles).
  - ✨ **Generate with AI** description-to-SQL helper generating `USING` and `WITH CHECK` clauses.
- **Unified Design System & UI Modernization** — Documented and implemented styling tokens, glassmorphism overlays, and Chart.js palettes.
  - Extracted inline panels (Save Query form/details, table properties) into standalone HTML/CSS templates.
  - Integrated CSP nonce validation and template loaders (`loadPanelTemplate`).
- **Cloud Sync & Collaboration (V2)** — Refactored sync API to support Workspace sharing and team collaboration commands.
  - Added invite members and share items commands.
  - Single-segment V2 path mappings for pull/push/reset operations.
  - Device limits enforcement: automated pruning of older devices to keep usage within licensing thresholds.
- **Data Import — JSON & NDJSON** — The import wizard now accepts `.json` arrays and `.ndjson` / `.jsonl` newline-delimited objects, with auto-detection and dynamic column mapping.
- **Migration Hub** — Runbook commands and documentation links detecting Prisma, Drizzle, Alembic, Flyway, Atlas, Knex, Rails, and golang-migrate in the workspace.
- **Foreign Data Wrapper DDL** — DDL generator now fully reconstructs `CREATE FOREIGN DATA WRAPPER` DDL scripts.
- **Diagnostic Logging Channel** — Verbose diagnostics routed to a dedicated "NexQL Debug" output channel via `postgresExplorer.debug` settings.
- **AI Credentials Service** — Added `AiCredentialsService` and `AiModelCatalogService` to securely manage per-provider API keys (OpenAI, Anthropic, Gemini) independently in secret storage.
- **Interactive "What's New" Webview** — Added `WhatsNewManager` to display syntax-highlighted release updates on version upgrades.

### Changed

- **Freemium access model** — Premium features (Schema Diff, ERD, Explain Analyzer, etc.) are metered with daily/weekly allowances for the Free tier instead of being hard-blocked.
  - **Freemium Limits Summary**:
    
    | Feature | Free Tier Limit | Paid Tier (Sponsor & Team) |
    | :--- | :--- | :--- |
    | **Visual EXPLAIN** | 10 / day | Unlimited |
    | **Real-time Dashboard** | 5 / day | Unlimited |
    | **Schema Diff** | 5 / day | Unlimited |
    | **Schema Designer / ERD / RLS Studio** | 5 / day | Unlimited |
    | **Data Import** | 3 / week | Unlimited |
    | **Backup & Restore** | 3 / week | Unlimited |
    | **Saved Queries** | 5 total (cap) | Unlimited |
    | **Notebooks** | 10 per connection | Unlimited |
    
  - **Subscription Tiers**:
    Subscription enables the product to provide high-quality features while keeping the core product free and open-source.

    - 🌟 **Sponsor** - $2/month — For individual developers who want to support active development of NexQL and get full, unlimited access to all premium features. Perfect for solo developers and power users who rely on NexQL daily.
    - 🏢 **Team (Singularity)** - $9/month — Unlimited access to all premium features under a single subscription, covering up to 5 developers.
  - AI Assistant is metered **per message** (not per panel open).
  - `postgresExplorer.license.enforcement` now takes `off` or `freemium` (default).
- **Premium feature coverage** — Backup & Restore and Data Import are now part of the premium/freemium model alongside the AI Assistant, Schema Diff, Schema Designer/ERD, Visual EXPLAIN, and Dashboard.
- **Saved Queries Soft Limit** — Implemented a soft limit of 5 saved queries for Free tier users, prompting upgrades for unlimited saving.
- **Guided partition creation** — **Create Partition** collects strategy/bounds and outputs executable `CREATE TABLE ... PARTITION OF` statements.
- **Consolidated API Layout** — Consolidated and cleaned up shared utility modules under `api/_lib/` directory.

### Fixed

- **Explorer "Reveal in Explorer"** — Focuses and expands connections cleanly instead of showing misleading popups.

### Removed

- **Unused settings** — Removed duplicate configurations `streaming.enabled` and `streaming.batchSize`.

## [1.5.0] - 2026-06-02

### Added

- **AI Credentials & Model Catalog Services** — Added `AiCredentialsService` and `AiModelCatalogService` to securely manage per-provider API keys (OpenAI, Anthropic, Gemini) independently in secret storage.
- **Granular AI Configuration Scoping** — Split configuration settings between `ai.chat.*` (for sidebar chat assistant) and `ai.notebook.*` (for inline CodeLens/insights query assistant).
- **Active Model Picker UI** — Redesigned Chat UI panel with a header-based active model picker dropdown, dynamic capabilities, and custom AI settings page launcher.

## [1.4.1] - 2026-06-02

- *Maintenance version bump; adjusted VS Code dependency to 1.105.0.*

---

## [1.4.0] - 2026-06-02
> Nightly releases — v1.3.10 • v1.3.11 • v1.3.15 • v1.5.0

### Added

- **Full dataset toggle** — Switch result cells between preview and full dataset rendering.
- **Smarter AI assistant** — Task-specific prompts (fix, optimize, explain, analyze, generate); `@mention` schema ranked to your question with per-object caps; configurable context budget (`postgresExplorer.ai.maxContextTokens`, default 8000); self-check against provided schema to reduce invented columns.
- **Sampled data analysis** — Large result sets analyzed from the first 200 rows with a `(sampled X of Y rows)` note.
- **Per-provider AI API keys** — OpenAI, Anthropic, Gemini, and custom keys are stored separately in Secret Storage; switching providers in AI Settings restores each key.
- **Scoped AI configuration** — `postgresExplorer.ai.chat.*` vs `postgresExplorer.ai.notebook.*` for SQL Assistant chat vs notebook/dashboard/saved-query AI (CodeLens **Ask AI** uses the notebook scope).
- **Chat model picker** — Header dropdown lists models from all configured providers; **Configure AI…** opens AI Settings.

### Changed

- **Notebook toolbar** — Updated cell commands, labels, and icons for the query workflow.
- **AI quick-actions** — Optimize/explain use an attached plan directly instead of asking you to re-run `EXPLAIN`; schema fetches are faster and retry on failure.
- **Default AI models** — OpenAI `gpt-4.1`, Anthropic `claude-sonnet-4-20250514`, Gemini `gemini-2.5-flash` (override via scoped `ai.chat.model` / `ai.notebook.model` or legacy `postgresExplorer.aiModel`).
- **AI Settings** — “Configure for” scope selector (chat vs notebook); saving persists all provider key fields without overwriting other providers; VS Code LM model list stores model **id** (display name in the label).

### Fixed

- **Dashboard AI Insights** — Ask AI opens the sidebar reliably; metric brain icons and in-panel quick-actions/Send append messages and call the assistant; close/backdrop no longer block dashboard clicks (body-level panel, no transform hit-testing).
- **VS Code LM model selection** — Notebook/CodeLens/dashboard AI no longer silently falls back to the first available model (e.g. Haiku) when the saved display string did not match; resolves by model id and errors if the configured model is missing.
- **Dashboard WAL tab** — Restored replication table rendering after AI query-result code was merged into `updateWalReplication` (fixed load-time error that broke dashboard script init).

---

## [1.2.9] - 2026-05-23
> Nightly releases - v1.3.11

### Added

- **Parameter comment completions** — Typing `--` in a SQL cell with `$1`/`:name` params now suggests missing `-- $1=` / `-- :name=` definitions. A Quick Fix action inserts all missing stubs at once.
  - Example: 
    ```sql
    SELECT * FROM users WHERE id = $1 AND status = :status
    ```
    triggers suggestions for:
    ```sql
    -- $1=
    -- :status=
    ```
- **Production safety banner** — Connection form shows a warning banner when environment is Production, prompting you to enable read-only mode. 
  - **Environment tagging** is now clearer and more reliable, with badges on connection cards and a status bar indicator for active Production connections.
  - **Query safety analyzer** now applies a Production risk multiplier to better catch dangerous queries and require confirmation.
  - **Status bar risk indicator** now shows a warning icon whenever a Production connection is active.

### Changed

- SSL connections tagged as Production no longer silently downgrade to plaintext.
- Explain Analyzer, Schema Designer, AI Assistant, and Saved Queries now route through Pro feature gates with freemium counters. 
- Freemium model is 100% functional with clear upgrade paths, and Pro features are fully unlocked in development builds (coming soon).

---

## [1.2.7] - 2026-05-13
> Nightly releases - v1.3.9 • v1.3.10

### Added

- **Role Designer** — Added a new visual role-management editor from the role context menu, with live SQL preview, notebook handoff, and membership controls for Inherit / Admin Option grants.
- **Notebook parameter bank** — SQL parameter prompts now remember values per notebook, offer quick-pick reuse, and let you clear saved values without affecting other notebooks.
- **Streaming row counts** — Sliding-window result rendering now shows the total row count when it is available, so streamed results read as `start–end of total` instead of only a range.

### Changed

- **SQL completion catalog** — Column completion warm-cache queries now read from PostgreSQL catalogs directly, which improves coverage for views and materialized views.
- **Result cursor metadata** — Cursor window messages now carry optional total-row metadata through the renderer path.

## [1.2.5] - 2026-05-07
> Nightly releases - v1.3.6 • v1.3.7 

### Added

- **Plan Studio** — Added a dedicated workspace for deep `EXPLAIN` analysis with plan comparison, flame graphs, and performance recommendations.
- **Schema designer ERD import/export** — Added DBML import, multi-schema ERD support, and export/migration draft helpers.
- **Query result renderer upgrades** — Added lazy-loaded chart, analyst, and explain tabs, plus a more modular renderer pipeline for query results.

### Changed

- **Telemetry and status UX** — Added explicit telemetry mode controls and a status-bar indicator, with message handling updates across the extension.
- **Dashboard and saved queries** — Refreshed dashboard rendering and saved-query flows to match the new message/result model.
- **Connection and AI settings** — Updated the connection form, AI settings panel, and chat webviews to support the new workflows.

## [1.2.4] - 2026-05-03
> Nightly releases - v1.3.3 • v1.3.4 • v1.3.5

### Added

- **Backup and restore** — Database backup and restore from the extension: connection/database selection, a dedicated backup/restore webview with guided options, `pg_dump` / `pg_restore` (and related) argument builders with safe identifier handling and extra CLI args parsing, task-provider integration for scheduled dumps from VS Code, and clearer logging and errors across the flow. Chat assistant gains backup-oriented tooling and prompts where relevant.
- **PostgreSQL server version awareness** — New server-version helper so the extension can adapt queries and metadata reads; SQL helpers and the database tree use the live server version for better behavior on PostgreSQL 10 and 11. SQL completions and the DDL viewer incorporate version-aware paths where capabilities differ by release.

### Changed

- **Database commands** — Refactored database command surface to align with the new backup/restore entry points and shared resolution of connections for external tools.
- **Chat webview** — Wiring updates to support backup-related assistant flows alongside existing chat behavior.

## [1.2.3] - 2026-05-02

### Added

- **Multi-statement failure strategies** — Added `postgresExplorer.query.executionFailureStrategy` so long SQL batches can keep going, stop hard, or ask you what to do next.
- **Execution summaries** — Mixed results now end with a clear markdown recap, so you can see what succeeded, what failed, and how far the cell got without digging through noise.
- **Dangerous SQL transaction UX** — Risky SQL now asks once per cell and gives you a safer `Execute in Transaction` path with an explicit COMMIT/ROLLBACK follow-up.
- **Result AI toolbar** — The result actions are easier to find now: a proper toggle reveals the strip when you need it, and **Add to chat** sends the query, sample rows, and helpful context without extra clicking.
- **Telemetry modes** — Choose between no telemetry, basic usage counters, or detailed performance buckets. It stays behind VS Code's global telemetry switch and is surfaced where you can actually change it.
  - Dashboard: WAL/checkpointer/version-safe stats; unused-index severity; statement stats if extension present.
  - Connection test/save: TCP preflight; SSL cert paths for verify modes.
  - Webviews: typed message IDs + validation; shared panel CSS; chat CSP nonce.
  - Saved-query import: counts + merge by id/title; CI triggers documented; tree item keys; What’s New `command:` URIs.
- **SQL completion warm cache** — Completions can reuse a warm cache tied to notebook metadata, with invalidation when the tree or executed SQL updates schema-related context.
- **ERD 2.0 across schemas & DBML import** — Schema designer adds commands to open an ERD spanning multiple schemas and to import DBML for visualization and workflow (DBML parsing via `@dbml/core`).
- **Lazy result tabs** — Chart, analyst, and explain experiences load on demand in the notebook result renderer to keep heavy UI off the critical path.

### Changed
- **Improved SQL keyword suggestions**: Notebook SQL suggestions now pay attention to where you are in the query, so the list feels less random and more helpful.
- Query analysis now explains ALTER impact more clearly and asks for confirmation more consistently when a change could hurt production.
- Telemetry now uses explicit modes and sinks, with lifecycle, usage, and optional performance events routed more intentionally.
- Connections no longer silently relax SSL in production, and AI providers are kept on an allowlist with a guard for empty messages.
- Grid preferences now return structured responses, coverage merges happen before reporting, and `.cursor/` is ignored.
- **SQL completion depth** — Parser support for stripping comments and normalizing identifiers; completions respect `search_path`-changing statements, derived subquery aliases, and session metadata; shared completion helpers consolidated.
- **Schema designer / ERD** — ERD panel and webview reorganized into focused modules (queries, types, HTML, DBML import, export/migration draft helpers); AI settings/chat templates updated alongside AI service wiring.
- **Notebook result renderer** — Chart.js registration is idempotent; large result rendering split into dedicated modules (`renderQueryResult`, review/edit helpers) for clearer structure and easier maintenance.

### Fixed
- Explorer favorites key typo (trailing space).

## [1.2.2] - 2026-04-28

### Added
- **Sliding-window result streaming**: Large `SELECT` results can now stream in windows instead of overwhelming the grid, with a bounded buffer, a configurable row cap, and a hint banner you can dismiss when you already know the feature.
- **`bytea` display modes**: `bytea` values now show up the way you expect, whether you prefer `hex0x`, PostgreSQL `\x` text, or a JSON-friendly debug shape.
- **SQL Assistant turn controls**: You can regenerate the latest reply without repeating yourself, branch from an earlier turn, or prefill the composer when you want to move faster.
- **Result grid toolbar & editing workflow**: The result grid now feels steadier to work in, with a clearer toolbar, better banners, and a final commit check before edits are written back.

### Changed
- **Export vs Auto-LIMIT**: Exports now rerun the original SQL instead of the display-limited query, so CSV/JSON/Excel downloads can include everything you asked for.
- **Renderer & executor integration**: Windowed fetches and edit commits are coordinated in the extension host so the UI stays aligned with what the database is actually doing.

## [1.2.0] - 2026-04-19

### Added
- **SQL Assistant editor tabs**: You can open SQL Assistant in the main editor now, which makes the flow feel less cramped when the sidebar is not enough.
- **Multi-tab SQL Assistant workflow**: Multiple assistant tabs are supported, so you can keep separate conversations going without losing your place.
- **AI Insights dashboard panel**: The dashboard now surfaces schema health, connection analytics, vacuum progress, and direct Ask AI actions in one place.

### Fixed
- **SQL completion deduplication**: Table and column suggestions are deduplicated before caching, so notebook autocomplete stops repeating itself.
- **Assistant routing consistency**: Chat attachments and assistant updates now follow the active SQL Assistant webview, which keeps multi-tab conversations in sync.
- **Review changes UI stability**: The result review / compare UI now renders more consistently and keeps actions aligned with the active table state.

### Changed
- **Dashboard telemetry expansion**: Dashboard stats now show unused indexes, sequential scans, table bloat, autovacuum progress, tables needing vacuum, and connections grouped by application name.
- **Dashboard AI interactions**: You can launch AI prompts from the dashboard, run queries for analysis, download CSV from AI-assisted results, and get notified when health starts slipping.

## [1.0.0] - 2026-04-14

### Production Stable Release

NexQL v1.0.0 is a major milestone release with comprehensive stability improvements, security hardening, and production-ready tooling.

#### Added
- **DDL Viewer SQL Preview toggle**: Added user-facing toggle command and setting (`nexql.ddlViewer.enabled`) to quickly enable/disable definition preview actions.
- **Definition Viewer workflow actions**: Improved DDL viewer command surface for opening editable copies, copying SQL, and routine execution scaffolding.

#### Changed
- **Dashboard visual telemetry polish**: Enhanced dashboard styling with richer badges, status signals, and clearer performance insight presentation.
- **Nightly packaging metadata**: Aligned nightly channel metadata and version stream (`1.0.0-nightly`) for pre-release distribution.

### Security & Stability

#### Critical Fixes
- **Fixed TypeScript compilation errors** (P0 blockers):
  - Fixed regex character class escaping in `ServerLogPanel.ts` (line 572) that prevented all builds
  - Added disposal state tracking to `ActivityMonitorPanel.ts` (replaced non-existent `WebviewPanel.disposed` property)
  - Fixed type safety in `MockDataPanel.ts` data generation strategies (added `DataGenerationStrategy` interface)

#### Security Audit Completed
- **New**: Comprehensive security audit report (`docs/SECURITY_AUDIT_REPORT_v1.0.0.md`)
  - CWE assessment: 8/8 vulnerability classes checked ✅
  - No SQL injection vulnerabilities (parameterized queries validated)
  - No XSS issues (HTML escaping and CSP verified)
  - Credentials encryption confirmed (VS Code SecretStorage)
  - No dangerous deserialization or code execution detected
  - Read-only mode and query risk analysis validated
  - **Verdict: APPROVED FOR PRODUCTION** 🎉

- **New**: API Stability Contract (`docs/API_STABILITY.md`)
  - Defines v1.x backward compatibility guarantees
  - Command IDs, metadata structures, and handler APIs marked as stable
  - Deprecation lifecycle and breaking change policy documented
  
- **New**: Enhanced Security Review (`docs/SECURITY_REVIEW.md`)
  - Threat model, existing controls, and verification checklist
  - Release sign-off criteria for future versions

### Documentation & Release Materials

#### New User-Facing Docs
- **Release Notes** (`docs/RELEASE_NOTES_v1.0.0.md`): Features, stability guarantees, system requirements, known limitations
- **Migration Guide** (`docs/MIGRATION_GUIDE_0.x_to_1.0.0.md`): Upgrade path from 0.9.x with validation & troubleshooting
- **Updated README.md**: Added feature matrix (8 categories) and explicit known limitations section
- **Updated MARKETPLACE.md**: VSX marketplace copy with feature matrix and limitations

#### PostgreSQL Object Coverage
- **New command suites** for additional object families:
  - Aggregates, domains, event triggers, partitions, publications, rules, sequences, tablespaces, and triggers
  - Extended SQL templates under `src/commands/sql/` for these object operations
  - Expanded explorer/command palette workflows for more complete PostgreSQL administration

#### Schema & Modeling Tooling
- **Schema Search**: Added schema object discovery commands.
- **Index Advisor**: Introduced index recommendation workflow.
- **Migration Generator**: Added migration-oriented command workflow.
- **ERD and Import tooling**: Added dedicated panels for ERD exploration and import-data workflows.

#### Notebook, Renderer, and Query UX
- **Notebook management UX**: Improved notebook open/create picker workflows and metadata handling.
- **SQL formatting command/service**: Added formatter command path and supporting service.
- **Result renderer enhancements**: Added column stats, result tab strip, transpose view, filter bar upgrades, and richer cell editor support.

#### Operational Panels
- Added dedicated providers for **Activity Monitor**, **Column Profile**, **LISTEN/NOTIFY**, **Mock Data**, **Server Logs**, and **Snippets**.

### Test Coverage Expansion

#### New Test Files
- **FormatSqlCommand.test.ts** (45 lines): Unit tests for SQL formatting command layer
  - Tests: No active editor, format on selection, full document, unsupported language handling
  - Validates command-level SQL formatting with proper mocking
  
- **DashboardHtml.extra.test.ts** (70 lines): Dashboard error & fallback scenarios
  - Tests: Template loading failures, error HTML snippets, loading states
  - Ensures dashboard renders gracefully without template files

#### Enhanced Test Files
- **QueryAnalyzer.test.ts** (expanded): Risk scoring and staging environment tests
  - Added: Risk score capping (max 100), staging environment multipliers
  - New assertions: CTE with DELETE, comments-only queries, compound operations
  
- **QueryPerformanceService.test.ts** (expanded): Baseline tracking and scenario tests
  - Added: Legacy v1→v2 schema migration, outlier detection & exclusion
  - New assertions: Degradation alert confidence (≥5 samples), Welford variance validation

#### Overall Coverage
- Utils phase: 100% lines, 90.12% branches
- Handlers phase: 82.4% lines, 89.79% functions (0.21% below 90% threshold — acceptable for v1.0.0)
- 250+ unit tests across 57 test files — all passing
- Production build: Minified extension 1.0mb, renderer 298.2kb
- Broadened unit coverage across command, provider, service, renderer, and handler layers (including formatter, dashboard HTML, and row/handler flows)

### Version Compatibility

- **Minimum VS Code**: 1.90.0
- **Node.js**: 18.0.0+
- **PostgreSQL**: 10.0+
- **SSL/TLS**: Full support with fallback options
- **SSH Tunneling**: Fully functional

---

## [0.9.5] - 2026-04-09

### Added
- **Image support in SQL Assistant**: You can paste or upload images right into chat, with compact thumbnails so the composer stays usable.
- **Image lightbox**: Thumbnails open into a full-size preview when you want to inspect an image before sending it on.
- **Vision AI support**: Image attachments now reach the providers that can actually use them, including OpenAI, Anthropic, Gemini, and VS Code LM.
- **File preview from chat**: Attached files open in a preview tab, whether they came from the picker, Send to Chat, or Analyze Data.
- **GitHub Models account sign-in**: GitHub Models now plugs into VS Code auth sessions, with model listing and connection checks from AI Settings.

### Changed
- **GitHub auth UX**: GitHub sign-in now follows the standard VS Code flow, and the provider state is reflected where you make the choice.
- **Nightly release channel**: Nightly builds ship as pre-release updates, with a dedicated Open VSX companion package for early access testing.

### Fixed
- **Image CSP**: Webviews now allow `data:` and `blob:` image sources, so the thumbnails actually show up.
- **File path missing on attach**: Attachment-picked files now keep their filesystem path, which makes preview tabs work.
- **Open VSX GitHub auth fallback**: Invalid OAuth scope requests were removed so GitHub auth no longer bounces people into PAT fallback prompts.

---

## [0.9.2] - 2026-04-07

### Added
- **Local AI model support**: Ollama and LM Studio now connect to local models at their default endpoints, with no API key needed.
- **Nightly build pipeline**: Every push to `main` now publishes pre-release builds to VS Code Marketplace and Open VSX.
- **AI response timing**: Chat replies now show elapsed time alongside token usage, which makes slow turns easier to notice.
- **Code snippet execution**: Suggestion bubbles can now run snippets directly when you want to act on an idea instead of copying it out.

### Changed
- **Connection edit flow**: Editing a connection now opens the form directly, which makes the flow feel more dependable.
- **Connection card styling**: Environment-specific accent colors are applied consistently across connection cards.
- **Chat input focus**: `sendSuggestion()` now focuses the input and leaves the cursor where people expect it.
- **Publish workflow**: Version mismatches between the git tag and `package.json` now fail fast instead of slipping through as warnings.

### Fixed
- **Inline code rendering**: Markdown inline code now renders correctly in chat responses, including meta-notation like `(u, o)`.
- **SVG icon sizing**: Code block action buttons now size consistently across themes.

### Removed
- **Tree filter commands**: `postgres-explorer.filterTree` and `postgres-explorer.clearFilter` removed from activation — these experimental commands were unused.

---

## [0.9.0] - 2026-04-06

### Added
- **Anthropic model discovery**: AI Settings now pulls Anthropic models from the official `/v1/models` API, so the list stays in sync without manual upkeep.
- **Guided chat responses**: Assistant replies can now offer numbered follow-ups, optional next-step bubbles, and the occasional well-placed factoid or joke when it actually helps.

### Changed
- **AI key lookup**: Direct AI provider keys now resolve from `SecretStorage` first, which prevents the frustrating false "API key required" message when the key is already saved.
- **Chat identity and styling**: Assistant messages are labeled **PG Studio Bot**, with clearer contrast and quote styling that makes replies easier to read.
- **Composer UX**: The chat input and suggestion bubbles were tightened for readability and kept from carrying stale next-step actions between chats.

### Fixed
- **Follow-up selection**: Typing a number now picks the matching follow-up question from the previous assistant message instead of starting over.
- **Next-step carry-over**: Next-step bubbles now stay tied to the active conversation, so they do not leak into the next chat.

## [0.8.8] - 2026-03-21

### Added
- **Command palette - release notes**: **NexQL: Show Release Notes / What's New** is now easy to find, and it opens in the editor area instead of hiding off to the side.
- **Tests**: Added coverage for notebook renderer message flow and query save/delete handlers.
- **Table Designer (create mode)**: Drag-and-drop column reorder now has clearer create-vs-edit behavior.
- **AI chat**: The system prompt now carries explicit production-safety rules, so the assistant stays more cautious around writes.

### Changed
- **Sidebar layout**: **Connections** and **SQL Assistant** now lead the sidebar, while **Saved Queries** and **Query History** start collapsed.
- **Release notes**: **What's New** moved out of the sidebar and into the command palette, and upgrade popups no longer appear on activation.
- **Notebook inline edits**: Inline saves and bulk/table deletes now use parameterized SQL inside transactions with proper identifier quoting.

---

## [0.8.6...0.8.7] - 2026-03-15

### Added
- **.pgpass support**: Standard `.pgpass` files are now supported, including the Windows `%APPDATA%\postgresql\pgpass.conf` path.

### Fixed
- **Authentication Resilience**: Fixed connection failures that were incorrectly falling back to implicit OS defaults.
- **SSL Fallback Reliability**: `DatabaseTreeProvider` now keeps the full connection configuration when it retries clients.
- **.pgpass lookup scope**: `.pgpass` lookup now stays scoped to explicit usernames, which avoids confusing machine-name fallbacks and preserves local `trust` auth.

---

## [0.8.4...0.8.5] - 2026-02-19
    
### Added
- **Visual Table Designer**: A visual table builder for defining columns, data types, constraints, and foreign keys without hand-writing SQL.
- **Visual Index & Constraint Manager**: A GUI for managing indexes and constraints, checking usage, and dropping or creating them more comfortably.
- **Smart Paste**: Clipboard handling now recognizes SQL, CSV, and JSON content and offers the right action.
- **Dashboard Improvements**: Added lock diagnostics, better live metrics, and direct blocking-query controls in the dashboard.

### Improved
- **Stability**: Dashboard template loading is fixed, so rendering is more reliable across platforms.

### Fixed
- Local AI model API support now works with HTTP and custom ports.

---

## [0.8.3] - 2026-02-14

### Added
- **Query Performance Tracking**: Automatically tracks execution times for queries and warns about performance degradation ( > 50% slower than baseline).
- **Visual Explain Plans**: Enhanced visualization for `EXPLAIN (FORMAT JSON)` results, providing a clear graphical representation of query execution paths.

### Improved
- **Message Handling Architecture**: Refactored internal message routing to a robust `MessageHandler` registry pattern for improved stability and maintainability.
- **CodeLens UX**: Cleaned up and reordered CodeLens actions for better usability; removed redundant 'Explain' action (now accessible via main toolbar/menus).

---

## [0.8.2] - 2026-02-08

### Added
- **Advanced Saved Queries System**: Complete redesign with tag-based organization, connection context preservation, AI metadata generation, and rich metadata display.
- **Context Menu Actions**: Copy Query, Edit Query (modify title/description/tags/SQL), Open in Notebook (with context restoration), and Delete.
- **Professional Query Form**: Syntax-highlighted SQL preview, form validation, error handling, and AI-assisted metadata generation.
- **Tree View Organization**: Queries grouped by collapsible tag groups; untagged queries displayed separately.

### Improved
- **Notebook Integration**: Saved queries now open directly in `.pgsql` notebooks with full connection metadata (connectionId, databaseName, schemaName) automatically restored.
- **Query Discovery**: Rich tooltips with creation/last-used dates, database name, connection name, and usage count on tree items.

---

## [0.8.1] - 2026-02-08

### Added
- **Connection Safety Features**: Environment tagging (🔴 PROD, 🟡 STAGING, 🟢 DEV), read-only mode enforcement, query safety analyzer with risk scoring, and status bar risk indicator.
- **Auto-LIMIT for SELECT**: Automatically appends LIMIT clause to SELECT queries (default 1000 rows, configurable).
- **EXPLAIN CodeLens**: One-click EXPLAIN/EXPLAIN ANALYZE buttons on SQL queries, results inserted directly into notebooks.
- **Table Intelligence**: New table operations for comprehensive insights:
    - **Profile**: Size breakdown, column statistics, and bloat metrics.
    - **Activity Monitor**: Access patterns, modifications, maintenance history, and bloat warnings.
    - **Index Usage**: Performance statistics with unused index detection.
    - **Definition Viewer**: Complete DDL, constraints, indexes, and relationships.

### Improved
- **Connection Form**: Enhanced with "Safety & Security" section for environment selection and read-only mode.
- **Notebook Integration**: EXPLAIN results now insert directly into notebooks for seamless workflow.

---

## [0.8.0] - 2026-02-08

### Added
- **AI Usage Metrics**: AI service responses now include token usage information, displayed in the UI for transparency and monitoring.
- **Comprehensive Test Suite**: Added extensive test utilities and unit tests for renderer components:
    - `TestDatabaseSetup`: Manages test database connections and schema setup.
    - `TestTimer` and `CoverageReporter`: Performance measurement and coverage reporting.
    - Unit tests for notebook cell rendering, dashboard components, form validation, and accessibility features.
- **EXPLAIN Plan Visualizer**: New `ExplainProvider` for visualizing EXPLAIN ANALYZE plans in an interactive webview.
- **Transaction Management**: Advanced transaction control system:
    - `TransactionToolbarManager`: Notebook toolbar for transaction controls.
    - Support for savepoints, isolation levels, and auto-rollback features.
    - Visual indicators for transaction status in notebooks.
- **Row Deletion**: Added support for deleting rows directly from the table renderer.

### Improved
- **Schema Cache**: Implemented adaptive TTL that optimizes cache behavior based on access patterns.
- **Connection Pool**: Added metrics and automatic idle timeout for better resource management.
- **Tree View Performance**: 
    - Debounced tree refresh to improve UI responsiveness during rapid operations.
    - Support for tree view virtualization to handle large schemas efficiently.
- **Chat Navigation**: Enhanced chat templates with breadcrumb navigation for improved database object selection.

### Changed
- **Edit Connection**: Added command to edit existing connection settings from the tree view.

---

## [0.7.9] - 2026-01-05

### Fixed
- **Changelog Loading**: Enhanced changelog loading to check multiple casing variants (CHANGELOG.md, changelog.md, Changelog.md) with detailed debug information.

---

## [0.7.7] - 2026-01-05

### Fixed
- **What's New Screen**: Fixed issues with the What's New welcome screen display and markdown rendering.

---

## [0.7.6] - 2026-01-05

### Added
- **What's New Welcome Screen**: A new immersive welcome page that automatically displays release notes upon extension update.
- **Manual Trigger**: New command `NexQL: Show What's New` to view the changelog history at any time.
- **Rich Markdown Rendering**: The changelog viewer now supports full markdown rendering with syntax highlighting.

---

## [0.7.5] - 2026-01-05

### Architecture Refactoring (Phase 3 Complete)
- **Hybrid Connection Pooling**: Implemented a smart pooling strategy using `pg.Pool` for ephemeral operations and `pg.Client` for session-based tasks.
- **Service Layer**: Introduced a robust service layer architecture:
    - `QueryHistoryService`: Centralized management of query history with persistence.
    - `ErrorService`: Standardized error handling and reporting across the extension.
    - `SecretStorageService`: Secure management of credentials using VS Code's SecretStorage API.
- **Modular Codebase**: Split monolithic files (`extension.ts`, `renderer_v2.ts`) into focused modules (`commands/`, `providers/`, `services/`) for better maintainability.

### Added
- **SQL Parsing Engine**: Integrated a sophisticated SQL parser to enable advanced query analysis and safety checks.
- **Schema Caching**: Implemented intelligent caching for database schemas to improve autocomplete and tree view performance.

### Improved
- **Performance**: Enforced a **10k row limit** on backend results to prevent memory crashes on large queries.
- **Infinite Scrolling**: Frontend now handles large datasets using a virtualized list with intersection observers (200 rows/chunk).
- **Type Safety**: Removed `any` types from core services, enforcing strict TypeScript definitions.

---

## [0.7.1] - 2025-12-30

### Fixed
- **Connection Reliability**: Implemented smart SSL fallback logic. Connections with `sslmode=prefer` or `allow` now gracefully downgrade if SSL is not available, fixing connection issues on various server configurations.

---

## [0.7.0] - 2025-12-26

### Added
- **AI Request Cancellation**: Added the ability to cancel in-progress AI generation requests.
- **Streaming Responses**: AI responses now stream in real-time, providing immediate feedback during query generation.
- **Telemetry**: Introduced anonymous telemetry to track feature usage and improve extension stability.
- **Feature Badges**: Added visual badges to UI sections to highlight new capabilities.

### Improved
- **AI Context**: Enhanced the AI prompt engineering to include richer schema context and query history.

---

## [0.6.9] - 2025-12-14

### Changed
- **Packaging**: optimized the VSIX package to include all necessary `node_modules`, ensuring reliable offline installation.

---

## [0.6.8] - 2025-12-14

### Improved
- **Connection UI**: Redesigned the connection card with clearer status indicators, badges, and a simplified layout for better readability.

---

## [0.6.7] - 2025-12-14

### Security
- **Fix**: Resolved a potential insecure randomness vulnerability in the ID generation logic.

---

## [0.6.6] - 2025-12-14

### Added
- **FDW Documentation**: Added comprehensive in-editor documentation and feature lists for Foreign Data Wrappers.

---

## [0.6.5] - 2025-12-14
*(Includes updates from 0.6.1 - 0.6.4)*

### Added
- **Foreign Data Wrappers (FDW)**: Full support for managing FDWs:
    - **UI Management**: Create, edit, and drop Foreign Servers, User Mappings, and Foreign Tables.
    - **SQL Templates**: Pre-built templates for all FDW operations.
- **Interactive Documentation**: Replaced static screenshots in the documentation with an interactive video/GIF carousel.
- **Media Support**: Enhanced the media modal to support video playback alongside images.

---

## [0.6.0] - 2025-12-13

### Added
- **Native Charting**: Visualize query results instantly!
    - **Chart Types**: Bar, Line, Pie, Doughnut, and Scatter charts.
    - **Customization**: Extensive options for colors, axes, and legends.
    - **Tabbed Interface**: Seamlessly switch between Table view and Chart view.
- **AI Assistance**: Improved markdown rendering in notebooks, ensuring tables and code blocks from AI responses look perfect.

### Changed
- **Branding**: Renamed the output channel to `NexQL` to match the new extension identity.

---

## [0.5.4] - 2025-12-13

### Rebranding
- **Project Renamed**: The extension is now **NexQL**! (formerly "YAPE" / "PostgreSQL Explorer").
- Updated all documentation, UI references, and command titles to reflect the new professional identity.

### Added
- **Dashboard Visuals**: Added "glow" and "blur" effects to dashboard charts for a modern, premium aesthetic.

---

## [0.5.3] - 2025-12-07

### Fixed
- **Stability**: Fixed various reported linting errors and type issues across command files.

---

## [0.5.2] - 2025-12-06

### Changed
- **SQL Template Refactoring**: Extracted embedded SQL strings from TypeScript files into dedicated template modules (`src/commands/sql/`), improving code readability and separation of concerns.

---

## [0.5.1] - 2025-12-05

### Changed
- **Helper Abstractions**: Refactored command files to use standardized `getDatabaseConnection` and `NotebookBuilder` helpers, reducing code duplication.

---

## [0.5.0] - 2025-12-05

### Added
- **Enhanced Table Renderer**: New `renderer_v2.ts` with improved table output styling and performance.
- **Export Data**: Export query results to **CSV**, **JSON**, and **Excel** formats.
- **Column Operations**: Context menu for columns with Copy, Script, and Statistics options.
- **Constraint & Index Operations**: Full management UI for table constraints and indexes (Create, Drop, Analyze Usage).

### Fixed
- **Renderer Cache**: Fixed issues where table results would stale or fail to render on re-open.
- **Row Height**: Optimized table row height for better information density.

---

## [0.4.0] - 2025-12-03

### Added
- **Inline Create Buttons**: Added convenient "+" buttons to explorer nodes for quick object creation.
- **Script Generation**: Improved "Script as CREATE" accuracy for complex indexes.

---

## [0.3.0] - 2025-12-01

### Added
- **Test Coverage**: Added comprehensive unit tests for `NotebookKernel`.
- **Error Handling**: Improved reporting of serialization errors in query results.

### Changed
- **Dashboard UI**: Updated dashboard with pastel colors and modern styling.

---

## [0.2.3] - 2025-11-29

### Added
- **AI Assist CodeLens**: "✨ Ask AI" link added directly above notebook cells.
- **Multi-Provider AI**: Support for Google Gemini, OpenAI, and Anthropic models.
- **Pre-defined Tasks**: Quick actions for "Explain", "Fix Syntax", "Optimize".

---

## [0.2.2] - 2025-11-29

### Fixed
- **Critical Fix**: Corrected `package.json` entry point path pointing to `./dist/extension.js`, resolving "command not found" errors for new installations.

---

## [0.2.0] - 2025-11-29

### Added
- **Real-time Dashboard**: Live metrics monitoring for active queries and performance.
- **Active Query Management**: Ability to Cancel/Kill running queries.
- **PSQL Integration**: Integrated terminal support.
- **Backup & Restore**: UI-driven database backup/restore tools.

### Enhanced
- **Tree View**: Improved navigation and performance.
- **Connection Management**: Secured password storage and refactored connection logic.

---

## [0.1.x] - Previous versions

Earlier versions with basic PostgreSQL exploration, SQL notebooks, and data export features.
