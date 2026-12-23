import { expect } from 'chai';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as sinon from 'sinon';
import { runConnectionTest } from '../../features/connections/connectionTest';
import { ConnectionManager } from '../../services/ConnectionManager';
import { SecretStorageService } from '../../services/SecretStorageService';
import { SSHService } from '../../services/SSHService';
import { KnownHostsStore } from '../../services/ssh/knownHosts';
import { ConnectionUtils } from '../../utils/connectionUtils';
import { startSshServer, testKey, type TestSshServer } from '../support/sshTestServer';

/** The real pg client, pool and PostgreSQL through a local SSH server and a jump host. */
describe('Queries over SSH', function () {
  this.timeout(30_000);
  const { DB_HOST = 'localhost', DB_PORT = '5432', DB_USER = 'testuser', DB_PASSWORD = 'testpass', DB_NAME = 'testdb' } = process.env;
  let sandbox: sinon.SinonSandbox;
  let dir: string;
  let servers: TestSshServer[];
  let config: any;
  let manager: ConnectionManager;

  beforeEach(async () => {
    sandbox = sinon.createSandbox();
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexql-ssh-pg-'));
    const user = testKey();
    const privateKeyPath = path.join(dir, 'id');
    fs.writeFileSync(privateKeyPath, user.private, { mode: 0o600 });
    servers = [await startSshServer([testKey()], user), await startSshServer([testKey()], user)];
    (SSHService as any).instance = undefined;
    SSHService.getInstance().configure({
      knownHosts: new KnownHostsStore(path.join(dir, 'known'), []),
      prompts: { confirmChangedHostKey: async () => false } as never,
    });
    sandbox.stub(SecretStorageService, 'getInstance').returns({ getPassword: async () => DB_PASSWORD } as never);
    const hop = (s: TestSshServer) => ({ host: '127.0.0.1', port: s.port, username: 'me', privateKeyPath });
    config = {
      id: 'ssh-test', name: 'ssh', host: DB_HOST, port: Number(DB_PORT), username: DB_USER, database: DB_NAME,
      ssh: { enabled: true, ...hop(servers[1]), jump: hop(servers[0]) },
    };
    (ConnectionManager as any).instance = undefined;
    manager = ConnectionManager.getInstance();
  });

  afterEach(async () => {
    await manager.closeAll();
    await Promise.all(servers.map((s) => s.close()));
    sandbox.restore();
    (SSHService as any).instance = undefined;
    (ConnectionManager as any).instance = undefined;
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('the connection test and saving both connect', async () => {
    const input = { ...config, password: DB_PASSWORD };
    expect(await runConnectionTest(input, false)).to.have.property('version').that.contains('PostgreSQL');
    expect(await runConnectionTest(input, true)).to.equal(true);
    expect(servers[0].signIns).to.be.greaterThan(0);
  });

  it('a pool opens one SSH connection per client, and results of any size arrive whole', async () => {
    const clients = await Promise.all([manager.getPooledClient(config), manager.getPooledClient(config), manager.getPooledClient(config)]);
    const pids = await Promise.all(clients.map(async (c) => (await c.query('select pg_backend_pid() as pid')).rows[0].pid));
    expect(new Set(pids).size).to.equal(3);
    const big = await clients[0].query("select g, repeat('x', 1000) as t from generate_series(1, 20000) g");
    expect(big.rows).to.have.length(20_000);
    expect(big.rows[19_999].g).to.equal(20_000);
    const echoed = await clients[1].query('select length($1::text) as n', ['y'.repeat(3_000_000)]);
    expect(echoed.rows[0].n).to.equal(3_000_000);
    clients.forEach((c) => c.release());
    await manager.closeAll();
    await new Promise((r) => setTimeout(r, 200));
    expect(servers.map((s) => s.open())).to.deep.equal([0, 0]);
  });

  it('a query that names only host and user goes through the tunnel of the saved connection', async () => {
    sandbox.stub(ConnectionUtils, 'getConnections').returns([config]);
    const { ssh: _omitted, ...withoutTunnel } = config;
    const client = await manager.getSessionClient(withoutTunnel, 's0');
    expect((await client.query('select 1 as ok')).rows[0].ok).to.equal(1);
    expect(servers.map((s) => s.signIns > 0)).to.deep.equal([true, true]);
  });

  it('a session can be cancelled from outside', async () => {
    const client = (await manager.getSessionClient(config, 's1')) as any;
    const running = client.query('select pg_sleep(20)').then(() => 'finished', (e: Error & { code: string }) => e.code);
    await new Promise((r) => setTimeout(r, 200));
    await manager.sendCancelRequest(config, client.processID, client.secretKey);
    expect(await running).to.equal('57014');
  });

  it('a session reports it when the SSH server goes away', async () => {
    const client = await manager.getSessionClient(config, 's2');
    const ended = new Promise((resolve) => client.once('end', resolve));
    await servers[0].close();
    await ended;
  });
});
