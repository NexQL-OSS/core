import * as net from 'net';
import { AgentProtocol, Server, utils, type ParsedKey } from 'ssh2';

/** A local SSH server for tests: signs in one public key and forwards TCP. */

export interface TestKey {
  private: string;
  public: string;
  parsed: ParsedKey;
  blob: Buffer;
}

export function testKey(type: 'ed25519' | 'ecdsa' = 'ed25519', passphrase?: string): TestKey {
  const options = {
    ...(type === 'ecdsa' ? { bits: 256 } : {}),
    ...(passphrase ? { passphrase, cipher: 'aes256-ctr', rounds: 4 } : {}),
  };
  // ssh2 now and then writes an Ed25519 key that it cannot read back.
  let pair = utils.generateKeyPairSync(type as 'ed25519', options as never);
  let read = utils.parseKey(pair.private, passphrase);
  while (read instanceof Error) {
    pair = utils.generateKeyPairSync(type as 'ed25519', options as never);
    read = utils.parseKey(pair.private, passphrase);
  }
  const parsed = read as ParsedKey;
  return { private: pair.private, public: pair.public, parsed, blob: parsed.getPublicSSH() };
}

export interface TestSshServer {
  port: number;
  /** Sign-ins that succeeded. */
  signIns: number;
  /** Sign-ins that were tried, successful or not. */
  authAttempts: number;
  /** `host:port` of every forward that was asked for. */
  forwards: string[];
  /** SSH connections that are open now. */
  open(): number;
  close(): Promise<void>;
}

export async function startSshServer(hostKeys: TestKey[], user: TestKey, port = 0): Promise<TestSshServer> {
  const clients = new Set<{ end(): void }>();
  const state: TestSshServer = {
    port: 0,
    signIns: 0,
    authAttempts: 0,
    forwards: [],
    open: () => clients.size,
    close: () =>
      new Promise((resolve) => {
        clients.forEach((c) => c.end());
        server.close(() => resolve());
      }),
  };
  const server = new Server({ hostKeys: hostKeys.map((k) => k.private) }, (client) => {
    clients.add(client);
    client.on('close', () => clients.delete(client));
    client.on('error', () => undefined);
    client.on('authentication', (ctx) => {
      state.authAttempts += 1;
      if (ctx.method !== 'publickey' || !ctx.key.data.equals(user.blob)) {
        ctx.reject(['publickey']);
        return;
      }
      if (ctx.signature && user.parsed.verify(ctx.blob as Buffer, ctx.signature, ctx.hashAlgo) !== true) {
        ctx.reject(['publickey']);
        return;
      }
      ctx.accept();
    });
    client.on('ready', () => {
      state.signIns += 1;
      client.on('tcpip', (accept, reject, info) => {
        state.forwards.push(`${info.destIP}:${info.destPort}`);
        const target = net.connect(info.destPort, info.destIP);
        target.once('connect', () => {
          const stream = accept();
          stream.on('error', () => target.destroy());
          target.on('close', () => stream.end());
          stream.on('close', () => target.destroy());
          target.pipe(stream).pipe(target);
        });
        target.on('error', () => reject());
      });
    });
  });
  await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve));
  state.port = (server.address() as net.AddressInfo).port;
  return state;
}

/** Stands in for the database: answers each chunk with the same bytes. */
export async function startEchoServer(): Promise<{ port: number; connections: () => number; close(): Promise<void> }> {
  let connections = 0;
  const sockets = new Set<net.Socket>();
  const server = net.createServer((s) => {
    connections += 1;
    sockets.add(s);
    s.on('error', () => undefined);
    s.on('close', () => sockets.delete(s));
    s.pipe(s);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    port: (server.address() as net.AddressInfo).port,
    connections: () => connections,
    close: () =>
      new Promise((resolve) => {
        sockets.forEach((s) => s.destroy());
        server.close(() => resolve());
      }),
  };
}

/** A minimal SSH agent holding one key, listening on a socket path. */
export async function startAgent(socketPath: string, key: TestKey): Promise<{ close(): Promise<void> }> {
  const sockets = new Set<net.Socket>();
  const server = net.createServer((socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    const agent = new AgentProtocol(false);
    agent.on('identities', (req) => agent.getIdentitiesReply(req, [key.parsed]));
    agent.on('sign', (req, _pubKey, data, options) =>
      agent.signReply(req, key.parsed.sign(data, (options as { hash?: string }).hash)),
    );
    socket.pipe(agent).pipe(socket);
  });
  await new Promise<void>((resolve) => server.listen(socketPath, resolve));
  return {
    close: () =>
      new Promise((resolve) => {
        sockets.forEach((s) => s.destroy());
        server.close(() => resolve());
      }),
  };
}

export async function roundTrip(stream: NodeJS.ReadWriteStream, text = 'ping'): Promise<string> {
  return new Promise((resolve, reject) => {
    stream.once('data', (d: Buffer) => resolve(d.toString()));
    stream.once('error', reject);
    stream.once('close', () => reject(new Error('closed before an answer')));
    stream.write(text);
  });
}
