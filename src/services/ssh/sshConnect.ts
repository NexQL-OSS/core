import * as fs from 'fs';
import * as net from 'net';
import * as os from 'os';
import * as path from 'path';
import type { Client, ClientChannel, ConnectConfig, ServerHostKeyAlgorithm } from 'ssh2';
import { loadSsh2 } from '../../lib/lazyNativeModules';
import { checkHostKey, hostKeyFingerprint, hostKeyType, type HostKeyCheck, type KnownHostsStore } from './knownHosts';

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

export interface ChangedHostKey {
  host: string;
  port: number;
  keyType: string;
  fingerprint: string;
  knownFingerprints: string[];
}

export interface SshPrompts {
  /** True only when the user explicitly accepts the new key. */
  confirmChangedHostKey(details: ChangedHostKey): Promise<boolean>;
  /** `undefined` when the user cancels. `retry` is true after a wrong passphrase. */
  askPassphrase(keyPath: string, retry: boolean): Promise<string | undefined>;
  getSavedPassphrase(keyPath: string): Promise<string | undefined>;
  savePassphrase(keyPath: string, passphrase: string): Promise<void>;
  forgetPassphrase(keyPath: string): Promise<void>;
}

export interface SshEnvironment {
  knownHosts: KnownHostsStore;
  prompts: SshPrompts;
  log?: (message: string) => void;
  clientFactory?: () => Client;
}

export class SshHostKeyError extends Error {
  constructor(
    message: string,
    readonly reason: 'changed' | 'revoked' | 'unreadable',
  ) {
    super(message);
    this.name = 'SshHostKeyError';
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
  // One retry: the first attempt ends when a changed key is found, so the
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

    const seen: { key?: Buffer; check?: HostKeyCheck } = {};
    config.hostVerifier = (key: Buffer): boolean => {
      seen.key = Buffer.from(key);
      seen.check = accepted?.equals(key) ? { kind: 'trusted' } : checkHostKey(entries, key);
      return seen.check.kind === 'trusted' || seen.check.kind === 'unknown';
    };

    let remembered = false;
    const remember = (): void => {
      if (remembered || !seen.key || !(accepted || seen.check?.kind === 'unknown')) {
        return;
      }
      remembered = true;
      try {
        env.knownHosts.record(hop.host, port, seen.key, { replace: !!accepted });
        env.log?.(`SSH host key of ${at} remembered: ${hostKeyType(seen.key)} ${hostKeyFingerprint(seen.key)}`);
      } catch (err) {
        env.log?.(`SSH host key of ${at} could not be remembered: ${err}`);
      }
    };

    const client = env.clientFactory ? env.clientFactory() : new (loadSsh2().Client)();
    try {
      await new Promise<void>((resolve, reject) => {
        // `handshake` comes after the server proved it owns the key, and before sign-in.
        client.once('handshake', remember);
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
      if (seen.check?.kind !== 'changed' || !seen.key || accepted) {
        throw err;
      }
      const details: ChangedHostKey = {
        host: hop.host,
        port,
        keyType: hostKeyType(seen.key),
        fingerprint: hostKeyFingerprint(seen.key),
        knownFingerprints: seen.check.knownFingerprints,
      };
      env.log?.(`SSH host key of ${at} changed: now ${details.fingerprint}, known ${details.knownFingerprints.join(', ')}`);
      if (!(await env.prompts.confirmChangedHostKey(details))) {
        throw new SshHostKeyError(`The SSH host key of ${at} has changed and was not accepted. Not connecting.`, 'changed');
      }
      accepted = seen.key;
      continue;
    }

    return client;
  }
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
