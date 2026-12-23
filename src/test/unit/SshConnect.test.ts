import { expect } from 'chai';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as net from 'net';
import * as os from 'os';
import * as path from 'path';
import * as sinon from 'sinon';
import * as vscode from 'vscode';
import { SecretStorageService } from '../../services/SecretStorageService';
import { SSHService, type SSHConfig } from '../../services/SSHService';
import { runConnectionTest } from '../../features/connections/connectionTest';
import {
  checkHostKey,
  findKnownHostEntries,
  hostKeyFingerprint,
  knownHostName,
  KnownHostsStore,
} from '../../services/ssh/knownHosts';
import {
  defaultSshAgent,
  SshHostKeyError,
  type ChangedHostKey,
  type HostKeyDetails,
  type SshPrompts,
} from '../../services/ssh/sshConnect';
import { runSshInBackground } from '../../services/ssh/sshContext';
import { createSshPrompts } from '../../services/ssh/sshPrompts';
import { ConnectionManager } from '../../services/ConnectionManager';
import {
  roundTrip,
  startAgent,
  startEchoServer,
  startSshServer,
  testKey,
  type TestKey,
  type TestSshServer,
} from '../support/sshTestServer';

const line = (host: string, key: TestKey): string => `${host} ${key.parsed.type} ${key.blob.toString('base64')}\n`;

describe('known SSH hosts', () => {
  const key = testKey();
  const other = testKey();
  const ecdsa = testKey('ecdsa');
  const kindOf = (content: string, host: string, port: number, k = key): string =>
    checkHostKey(findKnownHostEntries(content, knownHostName(host, port)), k.blob).kind;

  it('matches plain names, ports, lists and wildcards', () => {
    expect(kindOf(line('db.example.com', key), 'DB.example.com', 22)).to.equal('trusted');
    expect(kindOf(line('db.example.com', key), 'db.example.com', 2222)).to.equal('unknown');
    expect(kindOf(line('[db.example.com]:2222', key), 'db.example.com', 2222)).to.equal('trusted');
    expect(kindOf(line('[db.example.com]:22', key), 'db.example.com', 22)).to.equal('trusted');
    expect(kindOf(line('a,10.0.0.1,b', key), '10.0.0.1', 22)).to.equal('trusted');
    expect(kindOf(line('*.example.com', key), 'db.example.com', 22)).to.equal('trusted');
    expect(kindOf(line('*.example.com,!db.example.com', key), 'db.example.com', 22)).to.equal('unknown');
    expect(kindOf(line('db?', key), 'db1', 22)).to.equal('trusted');
  });

  it('matches hashed names, also with a port', () => {
    const salt = crypto.randomBytes(20);
    const hashed = (name: string): string =>
      `|1|${salt.toString('base64')}|${crypto.createHmac('sha1', salt).update(name).digest('base64')}`;
    expect(kindOf(line(hashed('db.example.com'), key), 'db.example.com', 22)).to.equal('trusted');
    expect(kindOf(line(hashed('[db.example.com]:2222'), key), 'db.example.com', 2222)).to.equal('trusted');
    expect(kindOf(line(hashed('db.example.com'), key), 'other.example.com', 22)).to.equal('unknown');
  });

  it('calls a different key changed, also when it has another type', () => {
    expect(kindOf(line('db', other), 'db', 22)).to.equal('changed');
    expect(kindOf(line('db', key), 'db', 22, ecdsa)).to.equal('changed');
    expect(kindOf(line('db', other) + line('db', key), 'db', 22)).to.equal('trusted');
  });

  it('honours @revoked, ignores CA lines, comments and damaged lines', () => {
    expect(kindOf(`${line('db', key)}@revoked ${line('*', key)}`, 'db', 22)).to.equal('revoked');
    expect(kindOf(`@cert-authority ${line('*', key)}`, 'db', 22)).to.equal('unknown');
    expect(kindOf(`# ${line('db', key)}\ndb ssh-ed25519\ndb ssh-ed25519 AAAA\n`, 'db', 22)).to.equal('unknown');
  });

  it('records in its own file only, and replaces only what it recorded', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexql-known-'));
    try {
      const user = path.join(dir, 'user');
      const own = path.join(dir, 'storage', 'own');
      fs.writeFileSync(user, line('db', other));
      const store = new KnownHostsStore(own, [user]);
      store.record('web', 22, ecdsa.blob);
      store.record('db', 22, ecdsa.blob);
      store.record('db', 22, ecdsa.blob);
      store.record('db', 2222, key.blob);
      expect(fs.readFileSync(own, 'utf8')).to.equal(line('web', ecdsa) + line('db', ecdsa) + line('[db]:2222', key));
      expect(store.holders('db', 22)).to.deep.equal({ own: true, user: true });
      expect(store.holders('web', 22)).to.deep.equal({ own: true, user: false });
      expect(store.ownHosts().map((h) => h.name)).to.deep.equal(['web', 'db', '[db]:2222']);
      store.forget('db');
      expect(fs.readFileSync(user, 'utf8')).to.equal(line('db', other));
      expect(fs.readFileSync(own, 'utf8')).to.equal(line('web', ecdsa) + line('[db]:2222', key));
      if (process.platform !== 'win32') {
        expect(fs.statSync(own).mode & 0o777).to.equal(0o600);
      }
      store.record('db', 22, key.blob);
      expect(checkHostKey(store.entriesFor('db', 22), key.blob).kind).to.equal('trusted');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('SSH connections against a real server', () => {
  const user = testKey();
  const hostKey = testKey();
  const newHostKey = testKey();
  let dir: string;
  let ownFile: string;
  let userFile: string;
  let keyPath: string;
  let db: Awaited<ReturnType<typeof startEchoServer>>;
  let servers: TestSshServer[];
  let asked: HostKeyDetails[];
  let accept: boolean;
  let changed: ChangedHostKey[];
  let offered: Array<{ details: HostKeyDetails; accept: () => void }>;
  let mode: 'ask' | 'accept-new';
  let passphrases: Array<string | undefined>;
  let passphraseQuestions: boolean[];
  let saved: Map<string, string>;
  let service: SSHService;

  const start = async (keys: TestKey[], port = 0): Promise<TestSshServer> => {
    const server = await startSshServer(keys, user, port);
    servers.push(server);
    return server;
  };
  const config = (server: TestSshServer, more: Partial<SSHConfig> = {}): SSHConfig => ({
    host: '127.0.0.1',
    port: server.port,
    username: 'me',
    privateKeyPath: keyPath,
    ...more,
  });
  const failure = async (work: Promise<unknown>): Promise<Error> => {
    try {
      await work;
    } catch (err) {
      return err as Error;
    }
    throw new Error('Expected a failure');
  };
  const query = async (c: SSHConfig): Promise<string> => {
    const stream = (await service.createStream(c, '127.0.0.1', db.port)) as unknown as NodeJS.ReadWriteStream & {
      destroy(): void;
    };
    try {
      return await roundTrip(stream);
    } finally {
      stream.destroy();
    }
  };

  beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexql-ssh-'));
    ownFile = path.join(dir, 'own');
    userFile = path.join(dir, 'known_hosts');
    keyPath = path.join(dir, 'id');
    fs.writeFileSync(keyPath, user.private, { mode: 0o600 });
    db = await startEchoServer();
    servers = [];
    asked = [];
    accept = true;
    changed = [];
    offered = [];
    mode = 'ask';
    passphrases = [];
    passphraseQuestions = [];
    saved = new Map();
    const prompts: SshPrompts = {
      confirmUnknownHostKey: async (d) => (asked.push(d), accept),
      offerUnknownHostKey: (details, record) => void offered.push({ details, accept: record }),
      reportChangedHostKey: (d) => void changed.push(d),
      reportPassphraseNeeded: () => undefined,
      askPassphrase: async (_p, retry) => (passphraseQuestions.push(retry), passphrases.shift()),
      getSavedPassphrase: async (p) => saved.get(p),
      savePassphrase: async (p, v) => void saved.set(p, v),
      forgetPassphrase: async (p) => void saved.delete(p),
    };
    (SSHService as unknown as { instance?: SSHService }).instance = undefined;
    service = SSHService.getInstance();
    service.configure({ knownHosts: new KnownHostsStore(ownFile, [userFile]), prompts, hostKeyChecking: () => mode });
  });

  afterEach(async () => {
    await Promise.all([...servers.map((s) => s.close()), db.close()]);
    (SSHService as unknown as { instance?: SSHService }).instance = undefined;
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const recorded = (): string => (fs.existsSync(ownFile) ? fs.readFileSync(ownFile, 'utf8') : '');
  const at = (server: TestSshServer): string => `[127.0.0.1]:${server.port}`;

  it('asks about an unknown host with its fingerprint, records it and connects, then stays silent', async () => {
    const server = await start([hostKey]);
    expect(await query(config(server))).to.equal('ping');
    expect(asked).to.deep.equal([
      { host: '127.0.0.1', port: server.port, keyType: 'ssh-ed25519', fingerprint: hostKeyFingerprint(hostKey.blob) },
    ]);
    expect(recorded()).to.equal(line(at(server), hostKey));
    expect(await query(config(server))).to.equal('ping');
    expect(asked).to.have.length(1);
  });

  it('records nothing and tries no sign-in when the question is cancelled', async () => {
    accept = false;
    const server = await start([hostKey]);
    const err = await failure(query(config(server)));
    expect(err).to.be.instanceOf(SshHostKeyError).with.property('reason', 'unknown');
    expect(err.message).to.contain('was not accepted');
    expect(recorded()).to.equal('');
    expect(server.authAttempts).to.equal(0);
    expect(db.connections()).to.equal(0);
  });

  it('records the key as soon as it is accepted, also when that connection then fails', async () => {
    const server = await start([hostKey]);
    const prompts = (service as unknown as { environment: { prompts: SshPrompts } }).environment.prompts;
    prompts.confirmUnknownHostKey = async () => (await server.close(), true);
    await failure(query(config(server)));
    expect(recorded()).to.equal(line(at(server), hostKey));
  });

  it('records an unknown host without asking with accept-new', async () => {
    mode = 'accept-new';
    const server = await start([hostKey]);
    expect(await query(config(server))).to.equal('ping');
    expect(asked).to.deep.equal([]);
    expect(recorded()).to.equal(line(at(server), hostKey));
  });

  it('keeps trusting keys recorded earlier and keys from the user file', async () => {
    const own = await start([hostKey]);
    const users = await start([newHostKey]);
    fs.writeFileSync(ownFile, line(at(own), hostKey));
    fs.writeFileSync(userFile, line(at(users), newHostKey));
    expect(await query(config(own))).to.equal('ping');
    expect(await query(config(users))).to.equal('ping');
    expect(asked).to.deep.equal([]);
    expect(recorded()).to.equal(line(at(own), hostKey));
  });

  for (const checking of ['ask', 'accept-new'] as const) {
    it(`refuses a changed key with ${checking}, with no way to accept it`, async () => {
      mode = checking;
      const first = await start([hostKey]);
      await query(config(first));
      await first.close();
      const second = await start([newHostKey], first.port);
      asked = [];
      const before = db.connections();

      const err = await failure(query(config(second)));
      expect(err).to.be.instanceOf(SshHostKeyError).with.property('reason', 'changed');
      expect(err.message)
        .to.contain(hostKeyFingerprint(hostKey.blob))
        .and.to.contain(hostKeyFingerprint(newHostKey.blob))
        .and.to.contain('NexQL: Forget SSH Host Key...')
        .and.not.to.contain('ssh-keygen');
      expect(changed).to.have.length(1);
      expect(changed[0].ownEntry).to.equal(true);
      expect(asked).to.deep.equal([]);
      expect(second.authAttempts).to.equal(0);
      expect(db.connections()).to.equal(before);
      expect(recorded()).to.equal(line(at(second), hostKey));
    });
  }

  it("points to ssh-keygen for a changed key that comes from the user's file", async () => {
    const server = await start([hostKey]);
    fs.writeFileSync(userFile, line(at(server), newHostKey));
    const err = await failure(query(config(server)));
    expect(err.message).to.contain(`ssh-keygen -R "${at(server)}"`).and.not.to.contain('Forget SSH Host Key');
    expect(changed[0].ownEntry).to.equal(false);
    expect(fs.readFileSync(userFile, 'utf8')).to.equal(line(at(server), newHostKey));
  });

  it('asks again after the host was forgotten', async () => {
    const first = await start([hostKey]);
    await query(config(first));
    await first.close();
    const second = await start([newHostKey], first.port);
    await failure(query(config(second)));
    service.knownHosts.forget(at(second));
    expect(await query(config(second))).to.equal('ping');
    expect(asked.map((d) => d.fingerprint)).to.deep.equal([hostKey, newHostKey].map((k) => hostKeyFingerprint(k.blob)));
    expect(recorded()).to.equal(line(at(second), newHostKey));
  });

  it('does not ask again when the key was accepted while this connection was starting', async () => {
    const server = await start([hostKey]);
    const store = service.knownHosts;
    const read = store.entriesFor.bind(store);
    // The first look finds nothing; the other connection records the key right after it.
    store.entriesFor = (host, port) => {
      const entries = read(host, port);
      store.entriesFor = read;
      store.record(host, port, hostKey.blob);
      return entries;
    };
    expect(await query(config(server))).to.equal('ping');
    expect(asked).to.deep.equal([]);
  });

  it('asks once for two connections to the same host at the same time', async () => {
    const server = await start([hostKey]);
    let answer: (() => void) | undefined;
    const dialog = sinon.stub(vscode.window, 'showWarningMessage').callsFake(((...args: unknown[]) =>
      new Promise((resolve) => (answer = () => resolve(args[3])))) as never);
    try {
      const prompts = createSshPrompts({ get: async () => undefined } as never);
      service.configure({ knownHosts: new KnownHostsStore(ownFile, []), prompts });
      const both = Promise.all([query(config(server)), query(config(server))]);
      while (!answer) {
        await new Promise((r) => setTimeout(r, 10));
      }
      // Time for the second connection to reach the question as well.
      await new Promise((r) => setTimeout(r, 200));
      answer();
      expect(await both).to.deep.equal(['ping', 'ping']);
      expect(dialog.callCount).to.equal(1);
      expect(recorded()).to.equal(line(at(server), hostKey));
    } finally {
      dialog.restore();
    }
  });

  it('never asks in the background: it fails, offers a review, and connects once accepted', async () => {
    const server = await start([hostKey]);
    const err = await failure(runSshInBackground(() => query(config(server))));
    expect(err).to.be.instanceOf(SshHostKeyError).with.property('reason', 'unknown');
    expect(err.message).to.contain('Connect to it once from the NexQL explorer');
    expect(asked).to.deep.equal([]);
    expect(offered).to.have.length(1);
    expect(server.authAttempts).to.equal(0);
    expect(recorded()).to.equal('');

    offered[0].accept();
    expect(await runSshInBackground(() => query(config(server)))).to.equal('ping');
  });

  it('stays in the background for the clients of a pool and keeps the error type', async () => {
    const server = await start([hostKey]);
    const err = await failure(runSshInBackground(() => service.createPgStream(config(server), '127.0.0.1', db.port)));
    expect(err).to.be.instanceOf(SshHostKeyError);
    expect(err.message).to.contain('SSH Connection failed');

    fs.writeFileSync(ownFile, line(at(server), hostKey));
    const factory = await service.createPgStream(config(server), '127.0.0.1', db.port);
    factory().destroy();
    fs.rmSync(ownFile);
    const socket = runSshInBackground(() => (factory() as unknown as { connect(): NodeJS.EventEmitter }).connect());
    const failed = await new Promise<Error>((resolve) => socket.once('error', resolve));
    expect(failed.message).to.contain('not known yet');
    expect(asked).to.deep.equal([]);
  });

  it('a lazy forward opened in the background never asks, whoever connects to it', async () => {
    const server = await start([hostKey]);
    let failed: ((err: Error) => void) | undefined;
    const error = new Promise<Error>((resolve) => (failed = resolve));
    const forward = await runSshInBackground(() =>
      service.openForward(config(server), '127.0.0.1', db.port, { lazy: true, onError: (e) => failed!(e) }),
    );
    try {
      net.connect(forward.port, forward.host).on('error', () => undefined);
      expect((await error).message).to.contain('not known yet');
      expect(asked).to.deep.equal([]);
      expect(offered).to.have.length(1);
    } finally {
      forward.dispose();
    }
  });

  it('a foreground pool caller asks even while a background one is already connecting', async () => {
    const server = await start([hostKey]);
    (ConnectionManager as unknown as { instance?: ConnectionManager }).instance = undefined;
    const manager = ConnectionManager.getInstance();
    const secrets = sinon.stub(SecretStorageService, 'getInstance').returns({ getPassword: async () => 'p' } as never);
    const connection = {
      id: 'bg', name: 'bg', host: '127.0.0.1', port: db.port, username: 'u', password: 'p',
      sslmode: 'disable', connectTimeout: 1, ssh: { enabled: true, ...config(server) },
    };
    try {
      const behind = failure(runSshInBackground(() => manager.getPooledClient(connection as never)));
      // The echo server is no database, so this fails too, but only after the question.
      const front = failure(manager.getPooledClient(connection as never));
      expect((await behind).message).to.contain('not known yet');
      expect(await front).not.to.be.instanceOf(SshHostKeyError);
      expect(asked).to.have.length(1);
    } finally {
      await manager.closeAll();
      secrets.restore();
      (ConnectionManager as unknown as { instance?: ConnectionManager }).instance = undefined;
    }
  });

  it('does not ask for a passphrase in the background', async () => {
    const locked = testKey('ed25519', 'correct horse');
    fs.writeFileSync(keyPath, locked.private, { mode: 0o600 });
    const server = await start([hostKey]);
    const err = await failure(runSshInBackground(() => query(config(server))));
    expect(err.name).to.equal('SshPassphraseError');
    expect(passphraseQuestions).to.deep.equal([]);
  });

  it('refuses an unknown host while nothing can ask', async () => {
    const server = await start([hostKey]);
    (SSHService as unknown as { instance?: SSHService }).instance = undefined;
    service = SSHService.getInstance();
    const err = await failure(query(config(server)));
    expect(err).to.be.instanceOf(SshHostKeyError).with.property('reason', 'unknown');
    expect(server.authAttempts).to.equal(0);
  });

  it('asks the server for the key type it knows, so a second key type is not a change', async () => {
    const ecdsa = testKey('ecdsa');
    const server = await start([hostKey, ecdsa]);
    fs.writeFileSync(userFile, line(`[127.0.0.1]:${server.port}`, ecdsa));
    expect(await query(config(server))).to.equal('ping');
    expect(asked).to.deep.equal([]);
  });

  it('refuses a revoked key without offering to accept it', async () => {
    const server = await start([hostKey]);
    fs.writeFileSync(userFile, `@revoked ${line('*', hostKey)}`);
    expect((await failure(query(config(server)))).message).to.contain('revoked');
    expect(asked).to.deep.equal([]);
    expect(server.signIns).to.equal(0);
  });

  it('refuses when a known_hosts file cannot be read', async () => {
    const server = await start([hostKey]);
    fs.mkdirSync(userFile);
    expect((await failure(query(config(server)))).message).to.contain('Cannot read the known SSH hosts');
    expect(server.signIns).to.equal(0);
  });

  it('checks the key in the connection test too', async () => {
    const server = await start([hostKey]);
    fs.writeFileSync(userFile, line(`[127.0.0.1]:${server.port}`, newHostKey));
    const input = {
      host: '127.0.0.1',
      port: db.port,
      username: 'u',
      password: 'p',
      sslmode: 'disable',
      ssh: { enabled: true, ...config(server) },
    };
    expect((await failure(runConnectionTest(input as never, false))).message).to.contain('has changed');
    expect(changed).to.have.length(1);
    expect(db.connections()).to.equal(0);
  });

  it('asks for a passphrase once, repeats after a wrong one, and keeps it', async () => {
    const server = await start([hostKey]);
    // Same key as `user`, but locked.
    const locked = testKey('ed25519', 'correct horse');
    fs.writeFileSync(keyPath, locked.private, { mode: 0o600 });
    const own = await startSshServer([hostKey], locked);
    servers.push(own);
    passphrases = ['wrong', 'correct horse'];
    expect(await query(config(own))).to.equal('ping');
    expect(passphraseQuestions).to.deep.equal([false, true]);
    expect(await query(config(own))).to.equal('ping');
    expect(passphraseQuestions).to.have.length(2);
    expect(saved.get(keyPath)).to.equal('correct horse');

    saved.set(keyPath, 'outdated');
    passphrases = [undefined];
    const err = await failure(query(config(own)));
    expect(err.message).to.contain('was not entered');
    expect(err.message).to.not.contain('outdated');
    expect(saved.has(keyPath)).to.equal(false);
    expect(server.signIns).to.equal(0);
  });

  it('signs in with the SSH agent', async function () {
    if (process.platform === 'win32') {
      this.skip();
    }
    const server = await start([hostKey]);
    const socketPath = path.join(dir, 'agent.sock');
    const agent = await startAgent(socketPath, user);
    const before = process.env.SSH_AUTH_SOCK;
    try {
      process.env.SSH_AUTH_SOCK = socketPath;
      expect(await query(config(server, { privateKeyPath: undefined, useAgent: true }))).to.equal('ping');
      delete process.env.SSH_AUTH_SOCK;
      const err = await failure(query(config(server, { privateKeyPath: undefined, useAgent: true })));
      expect(err.message).to.contain('No SSH agent is running');
    } finally {
      if (before === undefined) {
        delete process.env.SSH_AUTH_SOCK;
      } else {
        process.env.SSH_AUTH_SOCK = before;
      }
      await agent.close();
    }
  });

  it('finds the agent on each platform', () => {
    expect(defaultSshAgent({ SSH_AUTH_SOCK: '/run/agent' }, 'linux')).to.equal('/run/agent');
    expect(defaultSshAgent({}, 'darwin')).to.equal(undefined);
    expect(defaultSshAgent({}, 'win32')).to.equal('\\\\.\\pipe\\openssh-ssh-agent');
  });

  it('goes through a jump host and checks both host keys', async () => {
    const jump = await start([hostKey]);
    const target = await start([newHostKey]);
    const hop = { host: '127.0.0.1', port: jump.port, username: 'me', privateKeyPath: keyPath };
    expect(await query(config(target, { jump: hop }))).to.equal('ping');
    // One forward for the attempt that ended in the question, one after it.
    expect(jump.forwards).to.deep.equal([`127.0.0.1:${target.port}`, `127.0.0.1:${target.port}`]);
    expect(target.forwards).to.deep.equal([`127.0.0.1:${db.port}`]);
    expect(asked.map((d) => d.port)).to.deep.equal([jump.port, target.port]);
    expect(recorded()).to.contain(`[127.0.0.1]:${jump.port} `).and.to.contain(`[127.0.0.1]:${target.port} `);
    await new Promise((r) => setTimeout(r, 50));
    expect([jump.open(), target.open()]).to.deep.equal([0, 0]);

    fs.writeFileSync(ownFile, line(`[127.0.0.1]:${jump.port}`, testKey()));
    expect((await failure(query(config(target, { jump: hop })))).message).to.contain(`127.0.0.1:${jump.port} has changed`);
    fs.writeFileSync(ownFile, line(`[127.0.0.1]:${target.port}`, testKey()));
    expect((await failure(query(config(target, { jump: hop })))).message).to.contain(`127.0.0.1:${target.port} has changed`);
    await new Promise((r) => setTimeout(r, 50));
    expect([jump.open(), target.open()]).to.deep.equal([0, 0]);
  });

  it('opens a forward on 127.0.0.1, signs in on first use, and closes everything', async () => {
    const server = await start([hostKey]);
    const forward = await service.openForward(config(server), '127.0.0.1', db.port, { lazy: true });
    expect(server.signIns).to.equal(0);
    const connect = (): Promise<net.Socket> =>
      new Promise((resolve, reject) => {
        const s = net.connect(forward.port, forward.host, () => resolve(s));
        s.on('error', reject);
      });
    const a = await connect();
    const b = await connect();
    expect(await roundTrip(a, 'one')).to.equal('one');
    expect(await roundTrip(b, 'two')).to.equal('two');
    expect(server.signIns).to.equal(1);

    const closed = new Promise((resolve) => a.once('close', resolve));
    forward.dispose();
    await closed;
    const err = await failure(connect());
    expect((err as NodeJS.ErrnoException).code).to.equal('ECONNREFUSED');
    await new Promise((r) => setTimeout(r, 50));
    expect(server.open()).to.equal(0);
  });

  it('a lazy forward signs in again after the server hung up', async () => {
    const first = await start([hostKey]);
    const forward = await service.openForward(config(first), '127.0.0.1', db.port, { lazy: true });
    const ask = async (): Promise<string> => roundTrip(net.connect(forward.port, forward.host));
    expect(await ask()).to.equal('ping');
    await first.close();
    await start([hostKey], first.port);
    expect(await ask()).to.equal('ping');
    forward.dispose();
  });
});
