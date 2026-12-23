import { expect } from 'chai';
import * as sinon from 'sinon';
import * as vscode from 'vscode';
import { ConnectionManager } from '../../services/ConnectionManager';
import { SecretStorageService } from '../../services/SecretStorageService';
import { resolveTreeItemConnection } from '../../utils/resolveTreeItemConnection';

describe('resolveTreeItemConnection', () => {
  let sandbox: sinon.SinonSandbox;
  let connect: sinon.SinonStub;
  let password: string | undefined;

  beforeEach(() => {
    sandbox = sinon.createSandbox();
    password = undefined;
    connect = sandbox.stub().resolves({ release: () => undefined });
    sandbox.stub(vscode.workspace, 'getConfiguration').returns({
      get: () => [{ id: 'a', name: 'A', host: 'no-such-host.example', port: 1, username: 'u', database: 'main', cloudAuth: { kind: 'aws-iam' } }],
    } as never);
    sandbox.stub(SecretStorageService, 'getInstance').returns({ getPassword: async () => password } as never);
    sandbox.stub(ConnectionManager, 'getInstance').returns({ getPooledClient: connect } as never);
  });
  afterEach(() => sandbox.restore());

  const item = (fields: object) => ({ connectionId: 'a', ...fields }) as never;

  it('connects without a saved password, for sign-in methods that need none', async () => {
    const resolved = await resolveTreeItemConnection(item({ databaseName: 'other' }));
    expect(connect.firstCall.args[0]).to.include({ id: 'a', database: 'other' });
    expect(resolved!.connection.cloudAuth).to.deep.equal({ kind: 'aws-iam' });
    expect(resolved!.connection.password).to.equal(undefined);
  });

  it('hands over the saved password, and the default database', async () => {
    password = 'secret';
    const resolved = await resolveTreeItemConnection(item({}));
    expect(resolved!.connection.password).to.equal('secret');
    expect(connect.firstCall.args[0].database).to.equal('main');
  });
});
