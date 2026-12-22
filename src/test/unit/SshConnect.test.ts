import { expect } from 'chai';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as net from 'net';
import * as os from 'os';
import * as path from 'path';
import { SSHService, type SSHConfig } from '../../services/SSHService';
import { runConnectionTest } from '../../features/connections/connectionTest';
import {
  checkHostKey,
  findKnownHostEntries,
  hostKeyFingerprint,
  knownHostName,
  KnownHostsStore,
} from '../../services/ssh/knownHosts';
import { defaultSshAgent, type ChangedHostKey, type SshPrompts } from '../../services/ssh/sshConnect';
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
      store.record('db', 22, key.blob, { replace: true });
      expect(fs.readFileSync(user, 'utf8')).to.equal(line('db', other));
      expect(fs.readFileSync(own, 'utf8')).to.equal(line('web', ecdsa) + line('db', key));
      if (process.platform !== 'win32') {
        expect(fs.statSync(own).mode & 0o777).to.equal(0o600);
      }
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
  let asked: ChangedHostKey[];
  let accept: boolean;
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
    accept = false;
    passphrases = [];
    passphraseQuestions = [];
    saved = new Map();
    const prompts: SshPrompts = {
      confirmChangedHostKey: async (d) => (asked.push(d), accept),
      askPassphrase: async (_p, retry) => (passphraseQuestions.push(retry), passphrases.shift()),
      getSavedPassphrase: async (p) => saved.get(p),
      savePassphrase: async (p, v) => void saved.set(p, v),
      forgetPassphrase: async (p) => void saved.delete(p),
    };
    (SSHService as unknown as { instance?: SSHService }).instance = undefined;
    service = SSHService.getInstance();
    service.configure({ knownHosts: new KnownHostsStore(ownFile, [userFile]), prompts });
  });

  afterEach(async () => {
    await Promise.all([...servers.map((s) => s.close()), db.close()]);
    (SSHService as unknown as { instance?: SSHService }).instance = undefined;
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('remembers a new key without asking, then accepts it silently', async () => {
    const server = await start([hostKey]);
    expect(await query(config(server))).to.equal('ping');
    expect(fs.readFileSync(ownFile, 'utf8')).to.equal(line(`[127.0.0.1]:${server.port}`, hostKey));
    expect(await query(config(server))).to.equal('ping');
    expect(fs.readFileSync(ownFile, 'utf8').trim().split('\n')).to.have.length(1);
    expect(asked).to.deep.equal([]);
  });

  it("accepts a key from the user's known_hosts and writes nothing", async () => {
    const server = await start([hostKey]);
    fs.writeFileSync(userFile, line(`[127.0.0.1]:${server.port}`, hostKey));
    expect(await query(config(server))).to.equal('ping');
    expect(fs.existsSync(ownFile)).to.equal(false);
  });

  it('stops on a changed key, shows both fingerprints and reaches no database', async () => {
    const first = await start([hostKey]);
    await query(config(first));
    await first.close();
    const second = await start([newHostKey], first.port);
    const before = db.connections();

    const err = await failure(query(config(second)));
    expect(err.message).to.contain('has changed and was not accepted');
    expect(asked).to.have.length(1);
    expect(asked[0].fingerprint).to.equal(hostKeyFingerprint(newHostKey.blob));
    expect(asked[0].knownFingerprints).to.deep.equal([hostKeyFingerprint(hostKey.blob)]);
    expect(second.signIns).to.equal(0);
    expect(db.connections()).to.equal(before);
    expect(fs.readFileSync(ownFile, 'utf8')).to.contain(hostKey.blob.toString('base64'));

    accept = true;
    expect(await query(config(second))).to.equal('ping');
    expect(fs.readFileSync(ownFile, 'utf8')).to.equal(line(`[127.0.0.1]:${second.port}`, newHostKey));
    expect(await query(config(second))).to.equal('ping');
    expect(asked).to.have.length(2);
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
    expect(asked).to.have.length(1);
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
    expect(jump.forwards).to.deep.equal([`127.0.0.1:${target.port}`]);
    expect(target.forwards).to.deep.equal([`127.0.0.1:${db.port}`]);
    const recorded = fs.readFileSync(ownFile, 'utf8');
    expect(recorded).to.contain(`[127.0.0.1]:${jump.port} `).and.to.contain(`[127.0.0.1]:${target.port} `);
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
