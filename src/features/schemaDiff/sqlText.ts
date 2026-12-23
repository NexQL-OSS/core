/** Small SQL text helpers shared by Schema Diff. */

export const ident = (name: string): string => `"${name.replace(/"/g, '""')}"`;

export const literal = (value: string): string => `'${value.replace(/'/g, "''")}'`;

/** Text for a `--` comment: a line break in a name must not end the comment. */
export const inComment = (text: string): string => text.replace(/[\r\n]+/g, ' ');

export const commented = (statement: string): string =>
  statement.split(/\r\n|\r|\n/).map((line) => `-- ${line}`).join('\n');
