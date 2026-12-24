import { expect } from 'chai';
import * as sinon from 'sinon';
import pg from 'pg';
import { ConnectionManager } from '../../services/ConnectionManager';
import { SecretStorageService } from '../../services/SecretStorageService';
import { Client } from 'pg';
import { ConnectionUtils } from '../../utils/connectionUtils';

describe('ConnectionManager', () => {
  let sandbox: sinon.SinonSandbox;
  let secretStorageStub: sinon.SinonStubbedInstance<SecretStorageService>;

  beforeEach(() => {
    sandbox = sinon.createSandbox();
    // Mock SecretStorageService
    secretStorageStub = sandbox.createStubInstance(SecretStorageService);
    (SecretStorageService as any).instance = secretStorageStub;
    sandbox.stub(SecretStorageService, 'getInstance').returns(secretStorageStub as any);
  });

  afterEach(() => {
    sandbox.restore();
    // Reset singleton instance
    (ConnectionManager as any).instance = undefined;
  });

  it('should be a singleton', () => {
    const instance1 = ConnectionManager.getInstance();
    const instance2 = ConnectionManager.getInstance();
    expect(instance1).to.equal(instance2);
  });

  it('should create a new pool and client if one does not exist', async () => {
    const manager = ConnectionManager.getInstance();
    const config = {
      id: 'test-id',
      host: 'localhost',
      port: 5432,
      username: 'user',
      database: 'testdb',
      name: 'Test DB'
    };

    const poolClientStub = {
      release: sandbox.stub(),
      query: sandbox.stub()
    };

    const poolStub = {
      connect: sandbox.stub().resolves(poolClientStub),
      on: sandbox.stub(),
      end: sandbox.stub().resolves()
    };

    // Mock pg.Pool constructor
    const pgPoolStub = sandbox.stub(pg, 'Pool').returns(poolStub);

    const client = await manager.getPooledClient(config);

    expect(pgPoolStub.calledOnce).to.be.true;
    expect(poolStub.connect.calledOnce).to.be.true;
    expect(client).to.equal(poolClientStub);
  });

  it('should reuse existing pool', async () => {
    const manager = ConnectionManager.getInstance();
    const config = {
      id: 'test-id',
      host: 'localhost',
      port: 5432,
      username: 'user',
      database: 'testdb',
      name: 'Test DB'
    };

    const poolClientStub = {
      release: sandbox.stub(),
      query: sandbox.stub()
    };

    const poolStub = {
      connect: sandbox.stub().resolves(poolClientStub),
      on: sandbox.stub(),
      end: sandbox.stub().resolves()
    };

    const pgPoolStub = sandbox.stub(pg, 'Pool').returns(poolStub);

    await manager.getPooledClient(config);
    await manager.getPooledClient(config);

    // Pool constructor should only be called once
    expect(pgPoolStub.calledOnce).to.be.true;
    // Connect should be called twice (once for each request)
    expect(poolStub.connect.calledTwice).to.be.true;
  });

  it('should close connection (pool)', async () => {
    const manager = ConnectionManager.getInstance();
    const config = {
      id: 'test-id',
      host: 'localhost',
      port: 5432,
      username: 'user',
      database: 'testdb',
      name: 'Test DB'
    };

    const poolStub = {
      connect: sandbox.stub().resolves({ release: sandbox.stub() }),
      on: sandbox.stub(),
      end: sandbox.stub().resolves()
    };

    sandbox.stub(pg, 'Pool').returns(poolStub);

    await manager.getPooledClient(config);
    await manager.closeConnection(config);

    expect(poolStub.end.calledOnce).to.be.true;
  });

  it('should close all connections', async () => {
    const manager = ConnectionManager.getInstance();
    const config1 = { id: '1', host: 'h', port: 1, username: 'u', database: 'd1', name: 'n' };
    const config2 = { id: '2', host: 'h', port: 1, username: 'u', database: 'd2', name: 'n' };

    const poolStub1 = { connect: sandbox.stub().resolves({ release: sandbox.stub() }), on: sandbox.stub(), end: sandbox.stub().resolves() };
    const poolStub2 = { connect: sandbox.stub().resolves({ release: sandbox.stub() }), on: sandbox.stub(), end: sandbox.stub().resolves() };

    const pgPoolStub = sandbox.stub(pg, 'Pool');
    pgPoolStub.onCall(0).returns(poolStub1);
    pgPoolStub.onCall(1).returns(poolStub2);

    await manager.getPooledClient(config1);
    await manager.getPooledClient(config2);
    await manager.closeAll();

    expect(poolStub1.end.calledOnce).to.be.true;
    expect(poolStub2.end.calledOnce).to.be.true;
  });

  describe('settings of the saved connection', () => {
    const partial = { id: 'saved', name: 'Saved', host: 'db.example', port: 5432, username: 'user', database: 'app' };
    const callers: Array<[string, 'Pool' | 'Client', () => Promise<unknown>]> = [
      ['pooled', 'Pool', () => ConnectionManager.getInstance().getPooledClient(partial)],
      ['session', 'Client', () => ConnectionManager.getInstance().getSessionClient(partial, 'notebook')],
    ];

    /** Replaces pg's Pool and Client; returns the constructor stub and the queries that were sent. */
    const fakePg = (kind: 'Pool' | 'Client', connectError?: Error) => {
      const query = sandbox.stub().resolves({ rows: [] });
      const client = { query, on: sandbox.stub(), end: sandbox.stub().resolves(), release: sandbox.stub() };
      const connect = connectError ? sandbox.stub().rejects(connectError) : sandbox.stub().resolves(client);
      const created = sandbox.stub(pg, kind as any).returns({ ...client, connect });
      return { created, sent: () => query.getCalls().map((c) => String(c.args[0]?.text ?? c.args[0])) };
    };

    for (const [name, kind, open] of callers) {
      it(`${name}: uses the SSL mode, options and read-only mode the caller left out`, async () => {
        sandbox.stub(ConnectionUtils, 'findConnection').withArgs('saved').returns({
          ...partial, database: 'other', sslmode: 'verify-full', options: '-c search_path=app', readOnlyMode: true,
        });
        const { created, sent } = fakePg(kind);
        await open();
        const config = created.firstCall.args[0] as any;
        expect(config.ssl).to.include({ rejectUnauthorized: true });
        expect(config.options).to.equal('-c search_path=app');
        expect(config.database, 'what the caller gave wins').to.equal('app');
        expect(sent()).to.include('SET default_transaction_read_only = ON');
      });

      it(`${name}: never falls back to plain text on a production connection`, async () => {
        sandbox.stub(ConnectionUtils, 'findConnection').returns({ ...partial, sslmode: 'prefer', environment: 'production' });
        const { created } = fakePg(kind, new Error('The server does not support SSL connections'));
        const error = await open().then(() => undefined, (e: Error) => e);
        expect(error?.message).to.contain('does not support SSL');
        expect(created.callCount).to.equal(1);
      });
    }
  });
});
