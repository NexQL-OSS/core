import * as fs from 'fs';
import * as net from 'net';
import * as os from 'os';
import * as path from 'path';
import type { Client, ClientChannel, ConnectConfig, ServerHostKeyAlgorithm } from 'ssh2';
import { loadSsh2 } from '../../lib/lazyNativeModules';
import {
  checkHostKey,
  hostKeyFingerprint,
  hostKeyType,
  knownHostName,
  type HostKeyCheck,
  type KnownHostsStore,
} from './knownHosts';
import { isSshBackground } from './sshContext';

/**
 * The one way NexQL opens an SSH connection: queries, connection test, backup
 * and restore, and MCP all come through here, so host keys are always checked.
 * No VS Code imports; questions to the user go through {@link SshPrompts}.
 */

export interface SshHop {
  host: string;
  port: number;
  username: string;
  privateKeyPath?: string;
  password?: string;
  /** Sign in with the keys of the running SSH agent instead of a key file. */
  useAgent?: boolean;
}

export interface SSHConfig extends SshHop {
  /** One hop in between: NexQL signs in here first and reaches `host` through it. */
  jump?: SshHop;
}

export interface HostKeyDetails {
  host: string;
  port: number;
  keyType: string;
  fingerprint: string;
}

export interface ChangedHostKey extends HostKeyDetails {
  knownFingerprints: string[];
  /** NexQL's own file holds a key for the host, so the forget command helps. */
  ownEntry: boolean;
  /** What happened and how to remove the old key. */
  message: string;
}

export type HostKeyChecking = 'ask' | 'accept-new';

export interface SshPrompts {
  /** True only when the user explicitly accepts the key of a host seen for the first time. */
  confirmUnknownHostKey(details: HostKeyDetails): Promise<boolean>;
  /** Background work met an unknown host: a notice without a dialog. `accept` records the key. */
  offerUnknownHostKey(details: HostKeyDetails, accept: () => void): void;
  /** Tell the user about a changed key. There is nothing to accept. */
  reportChangedHostKey(details: ChangedHostKey): void;
  /** Background work needs a passphrase that is not stored. */
  reportPassphraseNeeded(keyPath: string): void;
  /** `undefined` when the user cancels. `retry` is true after a wrong passphrase. */
  askPassphrase(keyPath: string, retry: boolean): Promise<string | undefined>;
  getSavedPassphrase(keyPath: string): Promise<string | undefined>;
  savePassphrase(keyPath: string, passphrase: string): Promise<void>;
  forgetPassphrase(keyPath: string): Promise<void>;
}

export interface SshEnvironment {
  knownHosts: KnownHostsStore;
  prompts: SshPrompts;
  /** Default `ask`. With `accept-new` the key of an unknown host is recorded without a question. */
  hostKeyChecking?: () => HostKeyChecking;
  log?: (message: string) => void;
  clientFactory?: () => Client;
}

export class SshHostKeyError extends Error {
  constructor(
    message: string,
    readonly reason: 'unknown' | 'changed' | 'revoked' | 'unreadable',
  ) {
    super(message);
    this.name = 'SshHostKeyError';
  }
}

/** A passphrase is needed and nobody can be asked. */
export class SshPassphraseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SshPassphraseError';
  }
}

const READY_TIMEOUT_MS = 20_000;
const MAX_PASSPHRASE_ATTEMPTS = 3;

export function expandHome(p: string): string {
  return p === '~' || p.startsWith('~/') || p.startsWith('~\\') ? path.join(os.homedir(), p.slice(1)) : p;
}

/** The agent to use: `SSH_AUTH_SOCK`, or the OpenSSH agent's pipe on Windows. */
export function defaultSshAgent(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): string | undefined {
  const fromEnv = env.SSH_AUTH_SOCK?.trim();
  if (fromEnv) {
    return fromEnv;
  }
  return platform === 'win32' ? '\\\\.\\pipe\\openssh-ssh-agent' : undefined;
}

async function loadPrivateKey(
  configuredPath: string,
  prompts: SshPrompts,
): Promise<{ privateKey: Buffer; passphrase?: string }> {
  const keyPath = expandHome(configuredPath);
  let privateKey: Buffer;
  try {
    privateKey = fs.readFileSync(keyPath);
  } catch (err) {
    throw new Error(`Failed to read private key at ${configuredPath}: ${err}`);
  }
  const { parseKey } = loadSsh2().utils;
  const plain = parseKey(privateKey);
  if (!(plain instanceof Error) || !/encrypted/i.test(plain.message)) {
    // Not encrypted, or not a key at all: ssh2 reports the second case itself.
    return { privateKey };
  }

  const saved = await prompts.getSavedPassphrase(keyPath);
  if (saved !== undefined) {
    if (!(parseKey(privateKey, saved) instanceof Error)) {
      return { privateKey, passphrase: saved };
    }
    await prompts.forgetPassphrase(keyPath);
  }
  if (isSshBackground()) {
    prompts.reportPassphraseNeeded(keyPath);
    throw new SshPassphraseError(
      `The passphrase for ${configuredPath} is not stored yet. Connect once from the NexQL explorer to enter it.`,
    );
  }
  for (let attempt = 0; attempt < MAX_PASSPHRASE_ATTEMPTS; attempt++) {
    const answer = await prompts.askPassphrase(keyPath, attempt > 0 || saved !== undefined);
    if (answer === undefined) {
      throw new Error(`The passphrase for ${configuredPath} was not entered.`);
    }
    if (!(parseKey(privateKey, answer) instanceof Error)) {
      await prompts.savePassphrase(keyPath, answer);
      return { privateKey, passphrase: answer };
    }
  }
  throw new Error(`The passphrase for ${configuredPath} is not correct.`);
}

/** Host key algorithms ssh2 offers for each key type in known_hosts. Other types are not preferred. */
const HOST_KEY_ALGORITHMS: Record<string, ServerHostKeyAlgorithm[]> = {
  'ssh-ed25519': ['ssh-ed25519'],
  'ecdsa-sha2-nistp256': ['ecdsa-sha2-nistp256'],
  'ecdsa-sha2-nistp384': ['ecdsa-sha2-nistp384'],
  'ecdsa-sha2-nistp521': ['ecdsa-sha2-nistp521'],
  'ssh-rsa': ['rsa-sha2-512', 'rsa-sha2-256', 'ssh-rsa'],
};

async function buildConfig(
  hop: SshHop,
  env: SshEnvironment,
  sock: ClientChannel | undefined,
): Promise<ConnectConfig> {
  const config: ConnectConfig = {
    host: hop.host,
    port: hop.port || 22,
    username: hop.username,
    readyTimeout: READY_TIMEOUT_MS,
  };
  if (sock) {
    config.sock = sock;
  }
  const agent = defaultSshAgent();
  if (hop.useAgent) {
    if (!agent) {
      throw new Error('No SSH agent is running (SSH_AUTH_SOCK is not set). Start one, or choose a private key file.');
    }
    config.agent = agent;
  } else if (hop.privateKeyPath) {
    Object.assign(config, await loadPrivateKey(hop.privateKeyPath, env.prompts));
  } else if (hop.password) {
    config.password = hop.password;
  } else if (agent) {
    // Nothing chosen: do what `ssh` does and try the agent.
    config.agent = agent;
  }
  return config;
}

/** Signs in to one server. Resolves only after its host key was accepted. */
async function connectHop(
  hop: SshHop,
  env: SshEnvironment,
  openSock?: () => Promise<ClientChannel>,
): Promise<Client> {
  const port = hop.port || 22;
  const at = `${hop.host}:${port}`;
  // One retry: the first attempt ends when an unknown key is found, so the
  // question can stay open for as long as the user needs.
  for (let accepted: Buffer | undefined; ; ) {
    const entries = readEntries(env.knownHosts, hop.host, port);
    const config = await buildConfig(hop, env, openSock ? await openSock() : undefined);
    const known = [...new Set(entries.filter((e) => !e.revoked).map((e) => e.keyType))];
    const preferred = known.flatMap((type) => HOST_KEY_ALGORITHMS[type] ?? []);
    if (preferred.length > 0) {
      // Like OpenSSH: ask for a key type we can compare, instead of whatever the server likes best.
      const rest = Object.values(HOST_KEY_ALGORITHMS).flat().filter((a) => !preferred.includes(a));
      config.algorithms = { serverHostKey: [...preferred, ...rest] };
    }

    const acceptNew = env.hostKeyChecking?.() === 'accept-new';
    const seen: { key?: Buffer; check?: HostKeyCheck } = {};
    config.hostVerifier = (key: Buffer): boolean => {
      seen.key = Buffer.from(key);
      seen.check = checkHostKey(entries, key);
      if (seen.check.kind === 'unknown') {
        return acceptNew || !!accepted?.equals(key);
      }
      return seen.check.kind === 'trusted';
    };

    const client = env.clientFactory ? env.clientFactory() : new (loadSsh2().Client)();
    try {
      await new Promise<void>((resolve, reject) => {
        // `handshake` comes after the server proved it owns the key, and before sign-in.
        client.once('handshake', () => {
          if (seen.check?.kind === 'unknown' && seen.key) {
            remember(env, hop.host, port, seen.key);
          }
        });
        client.once('ready', () => resolve());
        // Stays attached: a later error must not become an uncaught exception.
        client.on('error', (err) => reject(err));
        client.once('close', () => reject(new Error(`The SSH server ${at} closed the connection.`)));
        client.connect(config);
      });
    } catch (err) {
      client.end();
      if (seen.check?.kind === 'revoked') {
        throw new SshHostKeyError(`The SSH host key of ${at} is marked as revoked in known_hosts. Not connecting.`, 'revoked');
      }
      if (seen.check?.kind === 'changed' && seen.key) {
        throw refuseChanged(env, hop.host, port, seen.key, seen.check.knownFingerprints);
      }
      if (seen.check?.kind !== 'unknown' || !seen.key || acceptNew || accepted) {
        throw err;
      }
      await askAboutUnknown(env, hop.host, port, seen.key);
      accepted = seen.key;
      continue;
    }

    return client;
  }
}

function remember(env: SshEnvironment, host: string, port: number, key: Buffer): void {
  try {
    env.knownHosts.record(host, port, key);
    env.log?.(`SSH host key of ${host}:${port} remembered: ${hostKeyType(key)} ${hostKeyFingerprint(key)}`);
  } catch (err) {
    env.log?.(`SSH host key of ${host}:${port} could not be remembered: ${err}`);
  }
}

/** Returns once the key may be used; throws otherwise. */
async function askAboutUnknown(env: SshEnvironment, host: string, port: number, key: Buffer): Promise<void> {
  // Another connection may have recorded it since this attempt started.
  if (checkHostKey(readEntries(env.knownHosts, host, port), key).kind === 'trusted') {
    return;
  }
  const at = `${host}:${port}`;
  const details: HostKeyDetails = { host, port, keyType: hostKeyType(key), fingerprint: hostKeyFingerprint(key) };
  if (isSshBackground()) {
    env.prompts.offerUnknownHostKey(details, () => remember(env, host, port, key));
    throw new SshHostKeyError(
      `The SSH host ${at} is not known yet. Connect to it once from the NexQL explorer to check its key.`,
      'unknown',
    );
  }
  if (!(await env.prompts.confirmUnknownHostKey(details))) {
    throw new SshHostKeyError(`The SSH host key of ${at} is not known and was not accepted. Not connecting.`, 'unknown');
  }
  // Recorded at once, so that a connection waiting on the same host does not ask again.
  remember(env, host, port, key);
}

function refuseChanged(
  env: SshEnvironment,
  host: string,
  port: number,
  key: Buffer,
  knownFingerprints: string[],
): SshHostKeyError {
  const fingerprint = hostKeyFingerprint(key);
  const keyType = hostKeyType(key);
  const holders = env.knownHosts.holders(host, port);
  const name = knownHostName(host, port);
  const remedies = [
    ...(holders.own ? ['run "NexQL: Forget SSH Host Key..."'] : []),
    ...(holders.user ? [`run: ssh-keygen -R ${name.startsWith('[') ? `"${name}"` : name}`] : []),
  ];
  const message =
    `The SSH host key of ${host}:${port} has changed. Not connecting. ` +
    `Known: ${knownFingerprints.join(', ')}. New: ${fingerprint} (${keyType}). ` +
    `If you know why it changed, remove the old key first: ${remedies.join(', and ')}.`;
  env.log?.(message);
  env.prompts.reportChangedHostKey({
    host,
    port,
    keyType,
    fingerprint,
    knownFingerprints,
    ownEntry: holders.own,
    message,
  });
  return new SshHostKeyError(message, 'changed');
}

function readEntries(store: KnownHostsStore, host: string, port: number): ReturnType<KnownHostsStore['entriesFor']> {
  try {
    return store.entriesFor(host, port);
  } catch (err) {
    throw new SshHostKeyError(err instanceof Error ? err.message : String(err), 'unreadable');
  }
}

export function forwardOut(client: Client, dbHost: string, dbPort: number): Promise<ClientChannel> {
  return new Promise((resolve, reject) => {
    client.forwardOut('127.0.0.1', 0, dbHost, dbPort, (err, stream) => (err ? reject(err) : resolve(stream)));
  });
}

/** Signs in, through the jump host when there is one. Ending the client also ends the jump connection. */
export async function connectSsh(config: SSHConfig, env: SshEnvironment): Promise<Client> {
  if (!config.jump) {
    return connectHop(config, env);
  }
  const { jump } = config;
  const jumpClient = await connectHop(jump, env);
  try {
    const client = await connectHop(config, env, () => forwardOut(jumpClient, config.host, config.port || 22));
    client.once('close', () => jumpClient.end());
    jumpClient.once('close', () => client.end());
    return client;
  } catch (err) {
    jumpClient.end();
    throw err;
  }
}

export interface LocalForward {
  host: '127.0.0.1';
  port: number;
  dispose(): void;
}

/**
 * Listens on a free port of 127.0.0.1 and passes each connection on to the
 * database. With `lazy`, the SSH sign-in waits for the first connection.
 */
export async function openLocalForward(
  connect: () => Promise<Client>,
  dbHost: string,
  dbPort: number,
  options: { lazy?: boolean; onError?: (err: Error) => void } = {},
): Promise<LocalForward> {
  let current: Promise<Client> | undefined;
  let disposed = false;
  const sockets = new Set<net.Socket>();

  const client = (): Promise<Client> => {
    if (!current) {
      const attempt = connect().then((c) => {
        // The next connection signs in again after the server hung up.
        c.once('close', () => {
          if (current === attempt) {
            current = undefined;
          }
        });
        if (disposed) {
          c.end();
          throw new Error('The SSH forward is closed.');
        }
        return c;
      });
      current = attempt;
      attempt.catch(() => {
        if (current === attempt) {
          current = undefined;
        }
      });
    }
    return current;
  };

  if (!options.lazy) {
    await client();
  }

  const server = net.createServer((socket) => {
    sockets.add(socket);
    socket.on('error', () => socket.destroy());
    socket.once('close', () => sockets.delete(socket));
    void client()
      .then((c) => forwardOut(c, dbHost, dbPort))
      .then((stream) => {
        if (socket.destroyed) {
          stream.destroy();
          return;
        }
        stream.on('error', () => socket.destroy());
        stream.once('close', () => socket.destroy());
        socket.once('close', () => stream.destroy());
        socket.pipe(stream).pipe(socket);
      })
      .catch((err: Error) => {
        options.onError?.(err);
        socket.destroy();
      });
  });
  const endClient = (): void => {
    void current?.then((c) => c.end()).catch(() => undefined);
  };
  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => resolve());
    });
  } catch (err) {
    endClient();
    throw err;
  }
  return {
    host: '127.0.0.1',
    port: (server.address() as net.AddressInfo).port,
    dispose: () => {
      if (disposed) {
        return;
      }
      disposed = true;
      server.close();
      for (const socket of sockets) {
        socket.destroy();
      }
      endClient();
    },
  };
}
