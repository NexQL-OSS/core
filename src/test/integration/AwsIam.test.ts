import { expect } from 'chai';
import { Client } from 'pg';
import * as sinon from 'sinon';
import { setAwsSigner } from '../../core/connection/cloudAuth/awsIam';
import { runConnectionTest } from '../../features/connections/connectionTest';
import { ConnectionManager } from '../../services/ConnectionManager';
import { SecretStorageService } from '../../services/SecretStorageService';
import { startTlsProxy } from '../support/tlsProxy';

/**
 * AWS IAM sign-in without AWS: a real server over SSL, and a role that accepts only the newest token.
 * That is stricter than AWS, where a token works for some minutes, and shows that none is used twice.
 */
describe('AWS IAM sign-in', function () {
  this.timeout(30_000);
  const { DB_HOST = 'localhost', DB_PORT = '5432', DB_USER = 'testuser', DB_PASSWORD = 'testpass', DB_NAME = 'testdb' } = process.env;
  let sandbox: sinon.SinonSandbox;
  let proxy: Awaited<ReturnType<typeof startTlsProxy>>;
  let admin: Client;
  let manager: ConnectionManager;
  let config: any;
  let requests: any[];

  before(async () => {
    proxy = await startTlsProxy({ host: DB_HOST, port: Number(DB_PORT) });
    admin = new Client({ host: DB_HOST, port: Number(DB_PORT), user: DB_USER, password: DB_PASSWORD, database: DB_NAME });
    await admin.connect();
    await admin.query('DROP ROLE IF EXISTS iam_user; CREATE ROLE iam_user LOGIN');
  });
  after(async () => {
    await admin.query('DROP ROLE IF EXISTS iam_user');
    await admin.end();
    await proxy.close();
  });

  // The server reads the password of a role before it asks the client, so the next one is set in time.
  const accept = (n: number) => admin.query(`ALTER ROLE iam_user PASSWORD 'token-${n}'`);

  beforeEach(async () => {
    await accept(1);
    sandbox = sinon.createSandbox();
    sandbox.stub(SecretStorageService, 'getInstance').returns({ getPassword: async () => 'an old password' } as never);
    requests = [];
    setAwsSigner(async (request) => {
      requests.push(request);
      await accept(requests.length + 1);
      return `token-${requests.length}`;
    });
    config = {
      id: 'iam', name: 'iam', host: 'localhost', port: proxy.port, username: 'iam_user', database: DB_NAME,
      cloudAuth: { kind: 'aws-iam', profile: 'work', region: 'eu-west-1' },
    };
    (ConnectionManager as any).instance = undefined;
    manager = ConnectionManager.getInstance();
  });
  afterEach(async () => {
    await manager.closeAll();
    (ConnectionManager as any).instance = undefined;
    setAwsSigner(undefined);
    sandbox.restore();
  });

  it('asks for a new token for every connection of a pool and for a session', async () => {
    const first = await manager.getPooledClient(config);
    const second = await manager.getPooledClient(config);
    const session = await manager.getSessionClient(config, 's');
    for (const client of [first, second, session]) {
      expect((await client.query('SELECT current_user AS u')).rows[0].u).to.equal('iam_user');
    }
    first.release();
    second.release();
    expect(requests).to.have.length(3);
    expect(requests[0]).to.deep.equal({ hostname: 'localhost', port: proxy.port, username: 'iam_user', region: 'eu-west-1', profile: 'work' });
  });

  it('never signs in without SSL, and creates no token for such a connection', async () => {
    const plain = { ...config, port: Number(DB_PORT), host: DB_HOST };
    for (const sslmode of [undefined, 'prefer', 'allow', 'disable']) {
      const error = await manager.getSessionClient({ ...plain, sslmode }, String(sslmode)).then(() => undefined, (e: Error) => e);
      expect(error?.message, String(sslmode)).to.match(/SSL/);
      expect(await runConnectionTest({ ...plain, sslmode }, true).then(() => 'connected', () => 'refused')).to.equal('refused');
    }
    expect(requests).to.deep.equal([]);
  });

  it('verifies the server with verify-full, without a client certificate', async () => {
    const verified = { ...config, sslmode: 'verify-full', sslRootCertPath: proxy.ca };
    const client = await manager.getSessionClient(verified, 'v');
    expect((await client.query('SELECT 1 AS ok')).rows[0].ok).to.equal(1);
    expect(await runConnectionTest(verified, true)).to.equal(true);
    const wrongName = await manager.getSessionClient({ ...verified, id: 'other', host: '127.0.0.1' }, 'w').then(() => undefined, (e: Error) => e);
    expect(wrongName, 'the certificate is for localhost').to.be.instanceOf(Error);
    expect(requests).to.have.length(2);
  });

  it('the connection test explains a refused token', async () => {
    setAwsSigner(async () => 'not the right one');
    const error = await runConnectionTest(config, false).then(() => undefined, (e: Error) => e);
    expect(error?.message).to.contain('rds_iam').and.contain('rds-db:connect');
  });
});
