import type * as Pg from 'pg';
import type * as Ssh2 from 'ssh2';
import type PgCursor from 'pg-cursor';

/**
 * `pg` and `ssh2` are externals that together take ~70-90ms to require (ssh2
 * pulls in a native addon). Nothing needs them until the first connection, so
 * they load on first use instead of while VS Code activates the extension.
 * pg-cursor is bundled, but its top level requires pg internals, so it
 * loads lazily too.
 *
 * Use `import type` for their types and these loaders for values
 * (`new (loadPg().Pool)(...)`). Same module instance as a plain require, so
 * test stubs on `pg.Pool` / `pg.Client` still apply.
 */
let pgModule: typeof Pg | undefined;
let ssh2Module: typeof Ssh2 | undefined;
let pgCursorModule: typeof PgCursor | undefined;

export function loadPg(): typeof Pg {
  return (pgModule ??= require('pg') as typeof Pg);
}

export function loadSsh2(): typeof Ssh2 {
  return (ssh2Module ??= require('ssh2') as typeof Ssh2);
}

export function loadPgCursor(): typeof PgCursor {
  return (pgCursorModule ??= require('pg-cursor') as typeof PgCursor);
}
