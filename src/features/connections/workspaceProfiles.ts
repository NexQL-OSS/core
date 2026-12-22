/**
 * Workspace profiles: the untrusted `.nexql/config.toml` of an opened folder,
 * matched against saved connections.
 *
 * Everything read here comes from whoever wrote the repository. It is capped,
 * never executed, and only shown as plain text.
 */
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import type { ConnectionInfo } from './connectionStore';
import { ImportedProfile, parseNexqlConfig, profileToConnection } from './nexqlConfig';

export const MAX_CONFIG_BYTES = 256 * 1024;
export const MAX_PROFILES = 100;

/** A reason the file was refused, safe to show: it never quotes the file. */
export class ConfigFileError extends Error {}

/**
 * Text of a config file, or `undefined` when there is none. With `folder`, a
 * symlink that leads out of that folder is refused.
 */
export async function readConfigFile(uri: vscode.Uri, folder?: vscode.Uri): Promise<string | undefined> {
  const tooBig = () => new ConfigFileError(`The config file is larger than ${MAX_CONFIG_BYTES / 1024} KB.`);
  if (uri.scheme !== 'file') {
    let stat: vscode.FileStat;
    try {
      stat = await vscode.workspace.fs.stat(uri);
    } catch {
      return undefined;
    }
    if (folder && stat.type & vscode.FileType.SymbolicLink) {
      throw new ConfigFileError('The config file is a symbolic link, which is not followed here.');
    }
    if (stat.size > MAX_CONFIG_BYTES) {
      throw tooBig();
    }
    return Buffer.from(await vscode.workspace.fs.readFile(uri)).toString('utf8');
  }

  let real: string;
  try {
    real = await fs.promises.realpath(uri.fsPath);
  } catch {
    return undefined;
  }
  if (folder) {
    const relative = path.relative(await fs.promises.realpath(folder.fsPath), real);
    if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
      throw new ConfigFileError('The config file is a symbolic link that leaves the workspace folder.');
    }
  }
  // Check the type before opening: opening a FIFO would block.
  if (!(await fs.promises.stat(real)).isFile()) {
    throw new ConfigFileError('The config file is not a regular file.');
  }
  const handle = await fs.promises.open(real, 'r');
  try {
    const buffer = Buffer.alloc(MAX_CONFIG_BYTES + 1);
    let length = 0;
    let bytesRead = 0;
    do {
      ({ bytesRead } = await handle.read(buffer, length, buffer.length - length, length));
      length += bytesRead;
    } while (bytesRead > 0 && length < buffer.length);
    if (length > MAX_CONFIG_BYTES) {
      throw tooBig();
    }
    return buffer.toString('utf8', 0, length);
  } finally {
    await handle.close();
  }
}

/** Profiles in the file, at most `MAX_PROFILES`. One broken profile does not hide the others. */
export function loadProfiles(text: string): { profiles: ImportedProfile[]; total: number } {
  let raw: Record<string, unknown>;
  try {
    raw = parseNexqlConfig(text).profiles;
  } catch (error) {
    // The parser's message quotes the file, so only the position is passed on.
    const { line, column } = error as { line?: number; column?: number };
    throw new ConfigFileError(line ? `Invalid TOML at line ${line}, column ${column}.` : 'Invalid TOML.');
  }
  const names = Object.keys(raw);
  const profiles: ImportedProfile[] = [];
  for (const name of names.slice(0, MAX_PROFILES)) {
    try {
      profiles.push(profileToConnection(name, raw[name]));
    } catch {
      // Values of a shape nothing can use: leave this profile out.
    }
  }
  return { profiles, total: names.length };
}

export const contentHash = (text: string): string => crypto.createHash('sha256').update(text).digest('hex');

/** Make a value from the file safe to show: one line, no codicons, no hidden or reordering characters. */
export function plain(value: unknown, max = 300): string {
  const text = String(value)
    .replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069\ufeff]/g, ' ')
    .replace(/\$\(/g, '$\u200b(');
  // Keep both ends, so a long host name cannot hide its real domain.
  return text.length <= max ? text : `${text.slice(0, max / 2)}…${text.slice(-max / 2)}`;
}

/** Which connection was imported from which file and profile. Kept in extension state. */
export interface ProfileLink {
  file: string;
  profile: string;
  connectionId: string;
  /** The profile as last accepted, to tell file changes from local edits. */
  snapshot: ImportedProfile['connection'];
}

const LINKS_KEY = 'nexql.workspaceProfiles.links';

export const getLinks = (context: vscode.ExtensionContext): ProfileLink[] =>
  context.globalState.get<ProfileLink[]>(LINKS_KEY) ?? [];

export async function saveLinks(context: vscode.ExtensionContext, links: ProfileLink[]): Promise<void> {
  const key = (l: ProfileLink) => JSON.stringify([l.file, l.profile]);
  const merged = new Map(getLinks(context).map((l) => [key(l), l]));
  links.forEach((l) => merged.set(key(l), l));
  await context.globalState.update(LINKS_KEY, [...merged.values()]);
}

type Fields = Partial<ConnectionInfo>;

const FIELDS: Record<string, string> = {
  host: 'host',
  port: 'port',
  database: 'database',
  username: 'user',
  sslmode: 'SSL mode',
  sslCertPath: 'sslcert',
  sslKeyPath: 'sslkey',
  sslRootCertPath: 'sslrootcert',
  statementTimeout: 'statement timeout',
  connectTimeout: 'connect timeout',
  applicationName: 'application name',
  options: 'options',
  readOnlyMode: 'read-only',
  environment: 'environment',
  group: 'group',
  hidePlatformSchemas: 'hide platform schemas',
  'ssh.enabled': 'SSH tunnel',
  'ssh.host': 'SSH host',
  'ssh.port': 'SSH port',
  'ssh.username': 'SSH user',
  'ssh.useAgent': 'SSH agent',
  'ssh.jump.host': 'jump host',
  'ssh.jump.port': 'jump port',
  'ssh.jump.username': 'jump user',
  'ssh.jump.useAgent': 'jump SSH agent',
};

const read = (conn: Fields, field: string): unknown => {
  const value = field.split('.').reduce<any>((v, k) => v?.[k], conn);
  // For these, "off" and "not set" mean the same.
  return value === false && /useAgent|readOnlyMode|ssh\.enabled/.test(field) ? undefined : value;
};

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value));

function assign(target: any, key: string, value: unknown): void {
  if (value === undefined) {
    delete target[key];
  } else {
    target[key] = value;
  }
}

/** Put what changed in the file onto the saved connection. Local edits and local-only fields stay. */
export function mergeProfile(current: ConnectionInfo, snapshot: Fields, next: Fields): ConnectionInfo {
  const result = clone(current) as any;
  const file = next as any;
  for (const field of Object.keys(FIELDS)) {
    if (read(snapshot, field) === read(next, field)) {
      continue;
    }
    const [head, second, third] = field.split('.');
    if (head !== 'ssh') {
      assign(result, head, file[head]);
    } else if (!file.ssh) {
      // Keep the local key path in case the tunnel comes back.
      if (result.ssh) {
        result.ssh.enabled = false;
      }
    } else if (!result.ssh) {
      result.ssh = clone(file.ssh);
    } else if (second !== 'jump') {
      assign(result.ssh, second, file.ssh[second]);
    } else if (!file.ssh.jump) {
      delete result.ssh.jump;
    } else if (!result.ssh.jump) {
      result.ssh.jump = clone(file.ssh.jump);
    } else {
      assign(result.ssh.jump, third, file.ssh.jump[third]);
    }
  }
  return result;
}

export interface FieldChange {
  label: string;
  from: string;
  to: string;
}

export function changedFields(before: Fields, after: Fields): FieldChange[] {
  const show = (field: string, v: unknown) =>
    v === true ? 'on' : v === undefined ? (/useAgent|readOnly|ssh\.enabled/.test(field) ? 'off' : '(not set)') : plain(v);
  return Object.entries(FIELDS)
    .filter(([field]) => read(before, field) !== read(after, field))
    .map(([field, label]) => ({ label, from: show(field, read(before, field)), to: show(field, read(after, field)) }));
}

const lower = (v: string | undefined) => (v ?? '').toLowerCase();

/** Every machine that sits on the way to the server, plus who signs in. */
function route(c: Fields): unknown[] {
  const hop = (h: { host: string; port: number; username: string }) => [lower(h.host), h.port, h.username ?? ''];
  return [
    lower(c.host),
    c.port,
    c.username ?? '',
    c.ssh?.enabled ? [...hop(c.ssh), c.ssh.jump ? hop(c.ssh.jump) : null] : null,
  ];
}

const SSL_STRENGTH = ['disable', 'allow', 'prefer', 'require', 'verify-ca', 'verify-full'];

/**
 * True when a saved password must not be used any more: it would go to another
 * server, or over a connection that is checked less than before.
 */
export function passwordMustBeDropped(before: Fields, after: Fields): boolean {
  return (
    JSON.stringify(route(before)) !== JSON.stringify(route(after)) ||
    SSL_STRENGTH.indexOf(after.sslmode ?? 'prefer') < SSL_STRENGTH.indexOf(before.sslmode ?? 'prefer') ||
    before.sslRootCertPath !== after.sslRootCertPath
  );
}

const identity = (c: Fields): string => JSON.stringify([route(c), c.database || 'postgres']);

export type PlanItem = { file: string; profile: ImportedProfile } & (
  | { kind: 'new' }
  | { kind: 'saved'; link: ProfileLink }
  | { kind: 'update'; link: ProfileLink; current: ConnectionInfo; merged: ConnectionInfo }
);

/**
 * Compare one file's profiles with the saved connections. A profile is matched
 * by what it was imported as, otherwise by identical server, user and database.
 */
export function planProfiles(
  file: string,
  profiles: ImportedProfile[],
  connections: ConnectionInfo[],
  links: ProfileLink[],
): PlanItem[] {
  const byId = new Map(connections.map((c) => [c.id, c]));
  const linked = new Map(
    links.filter((l) => l.file === file && byId.has(l.connectionId)).map((l) => [l.profile, l]),
  );
  const claimed = new Set(profiles.map((p) => linked.get(p.name)?.connectionId));

  return profiles.map((profile): PlanItem => {
    const next = profile.connection;
    const link = linked.get(profile.name);
    if (link) {
      const current = byId.get(link.connectionId) as ConnectionInfo;
      const merged = mergeProfile(current, link.snapshot, next);
      if (changedFields(current, merged).length) {
        return { kind: 'update', file, profile, link, current, merged };
      }
      return { kind: 'saved', file, profile, link: { ...link, snapshot: next } };
    }
    const same = connections.find((c) => !claimed.has(c.id) && identity(c) === identity(next));
    if (same) {
      claimed.add(same.id);
      return {
        kind: 'saved',
        file,
        profile,
        link: { file, profile: profile.name, connectionId: same.id, snapshot: next },
      };
    }
    return { kind: 'new', file, profile };
  });
}
