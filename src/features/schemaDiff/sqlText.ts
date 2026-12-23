/** Small SQL text helpers shared by Schema Diff. */

export const ident = (name: string): string => `"${name.replace(/"/g, '""')}"`;

export const literal = (value: string): string => `'${value.replace(/'/g, "''")}'`;

/** Whatever ends a line, and with it a comment, in SQL, JavaScript, Python or Ruby. */
const LINE_END = /\r\n|[\r\n\u2028\u2029]/;

/** Text for a comment of one line: a line break in a name must not end the comment. */
export const inComment = (text: string): string => text.split(LINE_END).join(' ');

/** Every line of the text as a comment, so that nothing in it can run. */
export const lineComments = (mark: string, text: string): string =>
  text.split(LINE_END).map((line) => `${mark} ${line}`).join('\n');

export const commented = (statement: string): string => lineComments('--', statement);
