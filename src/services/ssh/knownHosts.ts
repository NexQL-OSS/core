import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';

/**
 * SSH host key checks. The user's own `known_hosts` is only ever read. Keys
 * NexQL learns go to a separate file in its global storage. Same matching rules
 * as OpenSSH: wildcards, negation, hashed names, `[host]:port` and `@revoked`.
 */

export type HostKeyCheck =
  | { kind: 'trusted' }
  | { kind: 'unknown' }
  | { kind: 'changed'; knownFingerprints: string[] }
  | { kind: 'revoked' };

export interface KnownHostEntry {
  revoked: boolean;
  keyType: string;
  key: Buffer;
}

/** `host` for port 22, `[host]:port` otherwise. Host names are case-insensitive. */
export function knownHostName(host: string, port: number): string {
  const name = host.trim().toLowerCase();
  return port === 22 ? name : `[${name}]:${port}`;
}

/** `SHA256:...`, as `ssh-keygen -l` prints it. */
export function hostKeyFingerprint(key: Buffer): string {
  return `SHA256:${crypto.createHash('sha256').update(key).digest('base64').replace(/=+$/, '')}`;
}

/** The algorithm name at the start of an SSH public key blob. */
export function hostKeyType(key: Buffer): string {
  if (key.length < 4) {
    return '';
  }
  const length = key.readUInt32BE(0);
  return length > 0 && length <= 128 && key.length >= 4 + length ? key.toString('latin1', 4, 4 + length) : '';
}

function wildcardMatch(pattern: string, value: string): boolean {
  // Iterative on purpose: a pattern with many `*` must not backtrack for long.
  let p = 0;
  let v = 0;
  let star = -1;
  let mark = 0;
  while (v < value.length) {
    if (p < pattern.length && pattern[p] === '*') {
      star = p++;
      mark = v;
    } else if (p < pattern.length && (pattern[p] === '?' || pattern[p] === value[v])) {
      p++;
      v++;
    } else if (star !== -1) {
      p = star + 1;
      v = ++mark;
    } else {
      return false;
    }
  }
  while (p < pattern.length && pattern[p] === '*') {
    p++;
  }
  return p === pattern.length;
}

function hashedNameMatches(field: string, name: string): boolean {
  const [salt, hash] = field.slice('|1|'.length).split('|');
  if (!salt || !hash) {
    return false;
  }
  const expected = Buffer.from(hash, 'base64');
  const actual = crypto.createHmac('sha1', Buffer.from(salt, 'base64')).update(name).digest();
  return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
}

function hostFieldMatches(field: string, name: string): boolean {
  let matched = false;
  for (const raw of field.split(',')) {
    const negated = raw.startsWith('!');
    const pattern = negated ? raw.slice(1) : raw;
    if (!pattern) {
      continue;
    }
    const hit = pattern.startsWith('|1|')
      ? hashedNameMatches(pattern, name)
      : wildcardMatch(pattern.toLowerCase(), name);
    if (hit && negated) {
      return false;
    }
    matched = matched || hit;
  }
  return matched;
}

interface ParsedLine extends KnownHostEntry {
  hosts: string;
}

function parseLine(raw: string): ParsedLine | undefined {
  const line = raw.trim();
  if (!line || line.startsWith('#')) {
    return undefined;
  }
  const parts = line.split(/\s+/);
  let revoked = false;
  if (parts[0].startsWith('@')) {
    // `@cert-authority` lines name a CA, not a host key; NexQL has no host certificates.
    if (parts[0] !== '@revoked') {
      return undefined;
    }
    revoked = true;
    parts.shift();
  }
  if (parts.length < 3) {
    return undefined;
  }
  const key = Buffer.from(parts[2], 'base64');
  const keyType = hostKeyType(key);
  // The type inside the key is the one that counts; a line where they differ is damaged.
  return keyType && keyType === parts[1] ? { hosts: parts[0], revoked, keyType, key } : undefined;
}

/** Entries for one host. `name` comes from {@link knownHostName}. */
export function findKnownHostEntries(content: string, name: string): KnownHostEntry[] {
  // Some tools write port 22 as `[host]:22`.
  const literal22 = name.startsWith('[') ? undefined : `[${name}]:22`;
  const out: KnownHostEntry[] = [];
  for (const raw of content.split(/\r?\n/)) {
    const entry = parseLine(raw);
    if (!entry) {
      continue;
    }
    if (
      hostFieldMatches(entry.hosts, name) ||
      (literal22 !== undefined && entry.hosts.toLowerCase().split(',').includes(literal22))
    ) {
      out.push(entry);
    }
  }
  return out;
}

/** Judge a presented key against every entry known for the host. */
export function checkHostKey(entries: KnownHostEntry[], key: Buffer): HostKeyCheck {
  if (entries.some((e) => e.revoked && e.key.equals(key))) {
    return { kind: 'revoked' };
  }
  const known = entries.filter((e) => !e.revoked);
  if (known.some((e) => e.key.equals(key))) {
    return { kind: 'trusted' };
  }
  // A key of another type also counts as changed: otherwise a server in the
  // middle could pass as new by offering a type that was never recorded.
  return known.length > 0
    ? { kind: 'changed', knownFingerprints: [...new Set(known.map((e) => hostKeyFingerprint(e.key)))] }
    : { kind: 'unknown' };
}

function readIfPresent(file: string): string {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      return '';
    }
    throw new Error(`Cannot read the known SSH hosts in ${file}: ${err instanceof Error ? err.message : String(err)}`);
  }
}

/** The user's `known_hosts` files (read only) plus the file NexQL writes. */
export class KnownHostsStore {
  constructor(
    /** Undefined: nothing is recorded. */
    private readonly ownFile: string | undefined,
    private readonly readOnlyFiles: readonly string[],
  ) {}

  /** Throws when a file exists but cannot be read, so a changed key never passes as new. */
  entriesFor(host: string, port: number): KnownHostEntry[] {
    const name = knownHostName(host, port);
    const files = this.ownFile ? [...this.readOnlyFiles, this.ownFile] : this.readOnlyFiles;
    return files.flatMap((file) => findKnownHostEntries(readIfPresent(file), name));
  }

  /**
   * Record a key in NexQL's file. With `replace`, older keys NexQL recorded for
   * this host are removed; the user's own files stay as they are.
   */
  record(host: string, port: number, key: Buffer): void {
    if (!this.ownFile) {
      return;
    }
    const line = `${knownHostName(host, port)} ${hostKeyType(key)} ${key.toString('base64')}\n`;
    // Parallel connections accept the same key; one line is enough.
    if (readIfPresent(this.ownFile).includes(line)) {
      return;
    }
    fs.mkdirSync(path.dirname(this.ownFile), { recursive: true });
    fs.appendFileSync(this.ownFile, line, { mode: 0o600 });
  }

  /** Which of the two kinds of file hold a key for this host. */
  holders(host: string, port: number): { own: boolean; user: boolean } {
    const name = knownHostName(host, port);
    const holds = (file: string): boolean => findKnownHostEntries(readIfPresent(file), name).some((e) => !e.revoked);
    return { own: !!this.ownFile && holds(this.ownFile), user: this.readOnlyFiles.some(holds) };
  }

  /** The hosts in NexQL's own file, by the name they are stored under. */
  ownHosts(): Array<{ name: string; keys: string[] }> {
    const hosts = new Map<string, string[]>();
    for (const raw of this.ownFile ? readIfPresent(this.ownFile).split(/\r?\n/) : []) {
      const entry = parseLine(raw);
      if (entry && !entry.revoked) {
        const keys = hosts.get(entry.hosts) ?? [];
        hosts.set(entry.hosts, [...keys, `${entry.keyType} ${hostKeyFingerprint(entry.key)}`]);
      }
    }
    return [...hosts].map(([name, keys]) => ({ name, keys }));
  }

  /** Remove a host from NexQL's file. The user's own files stay as they are. */
  forget(name: string): void {
    if (!this.ownFile) {
      return;
    }
    const kept = readIfPresent(this.ownFile)
      .split(/\r?\n/)
      .filter((raw) => {
        const entry = parseLine(raw);
        return raw.trim() !== '' && !(entry && !entry.revoked && entry.hosts === name);
      });
    const temp = `${this.ownFile}.${process.pid}.tmp`;
    fs.writeFileSync(temp, kept.map((raw) => `${raw}\n`).join(''), { mode: 0o600 });
    fs.renameSync(temp, this.ownFile);
  }
}
