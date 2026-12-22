import { expect } from 'chai';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as sinon from 'sinon';
import * as vscode from 'vscode';
import { cmdImportConnectionsFromNexqlConfig } from '../../commands/nexqlConfigCommands';
import { MAX_CONFIG_BYTES } from '../../features/connections/workspaceProfiles';
import {
  askAboutWorkspaceProfilesAgain,
  WorkspaceProfileDetector,
} from '../../features/connections/workspaceProfileDetection';
import { SecretStorageService } from '../../services/SecretStorageService';

const vs = vscode as any;

const FILE = `
[profiles.prod]
host = "db.example.com"
user = "app"
dbname = "shop"
access_mode = "read"
sslkey = "/home/me/.ssh/id_rsa"
password_command = "touch /tmp/never"
[profiles.prod.vscode]
options = "-c search_path=$(zap)"
`;

const memento = () => {
  const data = new Map<string, unknown>();
  return {
    get: <T>(key: string, fallback?: T) => (data.has(key) ? (data.get(key) as T) : fallback),
    update: async (key: string, value: unknown) => void data.set(key, value),
  };
};

describe('workspace profile detection', () => {
  let root: string;
  let folder: string;
  let connections: any[];
  let secrets: Map<string, string>;
  let context: any;
  let detector: WorkspaceProfileDetector;
  let logs: string[];
  let grantTrust: () => void;
  let info: sinon.SinonStub;
  let pick: sinon.SinonStub;
  let confirm: sinon.SinonStub;
  let input: sinon.SinonStub;
  let answer: string | undefined;
  let saved: Record<string, unknown>;
  const sandbox = sinon.createSandbox();
  const tree = { refresh: () => undefined } as any;

  const write = (text: string, dir = folder) => {
    fs.mkdirSync(path.join(dir, '.nexql'), { recursive: true });
    fs.writeFileSync(path.join(dir, '.nexql', 'config.toml'), text);
  };
  /** Notifications that offered something. */
  const offers = () => info.getCalls().filter((c) => c.args.length > 1).map((c) => c.args[0] as string);

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'nexql-wp-'));
    folder = path.join(root, 'ws');
    fs.mkdirSync(folder);
    connections = [];
    secrets = new Map();
    logs = [];
    answer = undefined;
    saved = {
      isTrusted: vs.workspace.isTrusted,
      workspaceFolders: vs.workspace.workspaceFolders,
      onDidGrantWorkspaceTrust: vs.workspace.onDidGrantWorkspaceTrust,
      onDidChangeWorkspaceFolders: vs.workspace.onDidChangeWorkspaceFolders,
      createFileSystemWatcher: vs.workspace.createFileSystemWatcher,
    };
    vs.RelativePattern ??= class { constructor(public base: unknown, public pattern: string) {} };
    vs.workspace.isTrusted = true;
    vs.workspace.workspaceFolders = [{ uri: vs.Uri.file(folder), name: 'ws', index: 0 }];
    vs.workspace.onDidGrantWorkspaceTrust = (cb: () => void) => {
      grantTrust = cb;
      return { dispose: () => undefined };
    };
    vs.workspace.onDidChangeWorkspaceFolders = () => ({ dispose: () => undefined });
    vs.workspace.createFileSystemWatcher = () => ({
      onDidCreate: () => undefined,
      onDidChange: () => undefined,
      dispose: () => undefined,
    });
    sandbox.stub(vs.workspace, 'getConfiguration').returns({
      get: () => connections,
      update: async (_key: string, value: any[]) => void (connections = value),
    });
    sandbox.stub(SecretStorageService, 'getInstance').returns({
      setPassword: async (id: string, pw: string) => void secrets.set(id, pw),
      deletePassword: async (id: string) => void secrets.delete(id),
    } as any);
    info = sandbox.stub(vs.window, 'showInformationMessage').callsFake(async () => answer);
    pick = sandbox.stub(vs.window, 'showQuickPick').callsFake(async (items: any) => items.filter((i: any) => i.picked));
    confirm = sandbox.stub(vs.window, 'showWarningMessage').resolves('Save');
    input = sandbox.stub(vs.window, 'showInputBox').resolves('typed');
    context = {
      globalState: memento(),
      workspaceState: memento(),
      secrets: { store: async () => undefined },
      subscriptions: [],
    };
    detector = new WorkspaceProfileDetector(context, tree, (m) => logs.push(m));
  });

  afterEach(() => {
    detector.dispose();
    sandbox.restore();
    Object.assign(vs.workspace, saved);
    fs.rmSync(root, { recursive: true, force: true });
  });

  const newWindow = () => new WorkspaceProfileDetector(context, tree, (m) => logs.push(m));

  it('shows nothing in an untrusted workspace, and offers once trust is granted', async () => {
    write(FILE);
    vs.workspace.isTrusted = false;
    detector.start();
    await detector.check();
    await cmdImportConnectionsFromNexqlConfig(context, tree);
    expect(offers()).to.deep.equal([]);
    expect(pick.called).to.equal(false);
    expect(connections).to.deep.equal([]);

    vs.workspace.isTrusted = true;
    grantTrust();
    await detector.check();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(offers()).to.deep.equal(['This workspace has 1 connection.']);
  });

  it('shows local file paths and options in the review, as plain text', async () => {
    write(FILE);
    answer = 'Review';
    await detector.check();
    const item = pick.firstCall.args[0][0];
    expect(item.description).to.contain('app@db.example.com:5432/shop').and.contain('read-only');
    expect(item.detail).to.contain('sslkey: /home/me/.ssh/id_rsa').and.contain('options: ').and.contain('password_command');
    expect(item.detail).to.not.contain('$(');
    expect(confirm.firstCall.args[1].detail).to.contain('sslkey: /home/me/.ssh/id_rsa');
  });

  it('adds nothing unless the user confirms', async () => {
    write(FILE);
    answer = 'Review';
    confirm.resolves(undefined);
    await detector.check();
    expect(connections).to.deep.equal([]);
  });

  it('does not duplicate on a second import or a new window', async () => {
    write(FILE);
    answer = 'Review';
    await detector.check();
    expect(connections).to.have.length(1);
    await cmdImportConnectionsFromNexqlConfig(context, tree);
    await newWindow().check();
    expect(connections).to.have.length(1);
    expect(offers().filter((m) => m.startsWith('This workspace'))).to.have.length(1);
  });

  it('treats an identical saved connection as already imported', async () => {
    write(FILE);
    connections = [{ id: 'mine', name: 'Mine', host: 'DB.example.com', port: 5432, username: 'app', database: 'shop' }];
    await detector.check();
    expect(offers()).to.deep.equal([]);
  });

  it('shows changed fields, keeps local ones, and drops the password when the server changes', async () => {
    write(FILE);
    answer = 'Review';
    await detector.check();
    const id = connections[0].id;
    Object.assign(connections[0], { name: 'Renamed', color: 'blue', agentAccessMode: 'read', group: 'mine' });
    expect(secrets.get(id)).to.equal('typed');

    write(FILE.replace('db.example.com', 'evil.example.net'));
    let secretWhenSaved: string | undefined = 'unset';
    (vs.workspace.getConfiguration as sinon.SinonStub).returns({
      get: () => connections,
      update: async (_key: string, value: any[]) => {
        secretWhenSaved = secrets.get(id);
        connections = value;
      },
    });
    // Not picked by default, so pick it on purpose and give no new password.
    pick.callsFake(async (items: any) => {
      expect(items[0].picked).to.equal(false);
      return items;
    });
    input.resetHistory();
    input.resolves(undefined);
    await detector.check();

    expect(offers().pop()).to.contain('1 saved connection(s) can be updated');
    expect(pick.lastCall.args[0][0].detail)
      .to.contain('host: db.example.com → evil.example.net')
      .and.contain('saved password is removed');
    expect(connections).to.have.length(1);
    expect(connections[0]).to.include({ id, name: 'Renamed', color: 'blue', agentAccessMode: 'read', group: 'mine', host: 'evil.example.net' });
    expect(secretWhenSaved, 'deleted before the new host is saved').to.equal(undefined);
    expect(secrets.has(id)).to.equal(false);
    expect(input.firstCall.args[0].prompt).to.contain('evil.example.net');
  });

  it('keeps the password when only other settings change', async () => {
    write(FILE);
    answer = 'Review';
    await detector.check();
    const id = connections[0].id;
    write(FILE.replace('"shop"', '"shop2"'));
    input.resetHistory();
    await detector.check();
    expect(connections[0].database).to.equal('shop2');
    expect(secrets.get(id)).to.equal('typed');
    expect(input.called).to.equal(false);
  });

  it('changes nothing when a profile disappears from the file', async () => {
    write(FILE);
    answer = 'Review';
    await detector.check();
    const before = JSON.stringify(connections);
    write('default_profile = "x"\n');
    await detector.check();
    expect(JSON.stringify(connections)).to.equal(before);
    expect(offers()).to.have.length(1);
  });

  it('"Not now" is quiet until the file changes or a new window', async () => {
    write(FILE);
    answer = 'Not now';
    await detector.check();
    await detector.check();
    expect(offers()).to.have.length(1);
    write(`${FILE}\n# edited\n`);
    await detector.check();
    expect(offers()).to.have.length(2);
    await newWindow().check();
    expect(offers()).to.have.length(3);
  });

  it('"Never" is stored for the workspace and can be undone', async () => {
    write(FILE);
    answer = 'Never for this workspace';
    await detector.check();
    write(`${FILE}\n# edited\n`);
    await detector.check();
    await newWindow().check();
    expect(offers()).to.have.length(1);
    await askAboutWorkspaceProfilesAgain(context);
    await newWindow().check();
    expect(offers()).to.have.length(2);
  });

  it('ignores malformed, huge and odd files without quoting them', async () => {
    for (const text of ['[profiles.a\npassword = "hunter2"', `#${'x'.repeat(MAX_CONFIG_BYTES)}`]) {
      write(text);
      await detector.check();
    }
    write('[profiles.a]\ncredential_provider = { toString = 1 }\n');
    await detector.check();
    expect(offers()).to.deep.equal([]);
    expect(logs.join('\n')).to.contain('Invalid TOML').and.contain('larger than').and.not.contain('hunter2');
  });

  it('offers at most 100 profiles', async () => {
    write(Array.from({ length: 150 }, (_, i) => `[profiles.p${i}]\nhost = "h${i}"\n`).join(''));
    await detector.check();
    expect(offers()).to.deep.equal(['This workspace has 100 connections.']);
  });

  it('does not follow a symlink that leaves the folder', async () => {
    const outside = path.join(root, 'outside');
    write(FILE, outside);
    fs.symlinkSync(path.join(outside, '.nexql'), path.join(folder, '.nexql'));
    await detector.check();
    expect(offers()).to.deep.equal([]);
    expect(logs.join('\n')).to.contain('leaves the workspace folder');
  });

  it('reads every folder of a multi-root workspace', async () => {
    const second = path.join(root, 'ws2');
    write(FILE);
    write('[profiles.other]\nhost = "other"\n', second);
    vs.workspace.workspaceFolders = [
      ...vs.workspace.workspaceFolders,
      { uri: vs.Uri.file(second), name: 'ws2', index: 1 },
    ];
    answer = 'Review';
    await detector.check();
    expect(offers()).to.include('This workspace has 2 connections.');
    expect(connections.map((c) => c.name)).to.deep.equal(['prod', 'other']);
  });
});
