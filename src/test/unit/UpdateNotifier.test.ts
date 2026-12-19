import { EventEmitter } from 'events';
import { expect } from 'chai';
import * as sinon from 'sinon';
import * as vscode from 'vscode';

import {
  CHECK_FOR_NEW_RELEASE_SETTING,
  MAX_RELEASE_RESPONSE_BYTES,
  RELEASE_API_URL,
  STATE_LAST_CHECK_AT,
  STATE_LAST_ETAG,
  STATE_LAST_NOTIFIED,
  UpdateNotifier,
  requestLatestRelease,
} from '../../activation/UpdateNotifier';
import { WhatsNewManager } from '../../activation/WhatsNewManager';

function releasePayload(version: string, url = `https://github.com/NexQL-OSS/core/releases/tag/v${version}`): string {
  return JSON.stringify({ tag_name: `v${version}`, html_url: url });
}

function createContext(options: {
  version?: string;
  lastRunVersion?: string;
  extensionMode?: number;
  state?: Record<string, unknown>;
} = {}) {
  const state = new Map<string, unknown>(Object.entries(options.state ?? {}));
  if (options.lastRunVersion !== undefined) {
    state.set('postgres-explorer.lastRunVersion', options.lastRunVersion);
  }
  const context = {
    subscriptions: [] as { dispose(): void }[],
    globalState: {
      get: <T>(key: string, defaultValue?: T) => (state.has(key) ? (state.get(key) as T) : (defaultValue as T)),
      update: async (key: string, value: unknown) => {
        state.set(key, value);
      },
    },
    extension: {
      id: 'ric-v.postgres-explorer',
      packageJSON: { version: options.version ?? '2.8.0' },
    },
    extensionUri: vscode.Uri.file('/tmp/nexql'),
    extensionMode: options.extensionMode ?? vscode.ExtensionMode.Production,
  };
  return { context: context as unknown as vscode.ExtensionContext, state };
}

async function expectRejection(promise: Promise<unknown>, pattern: RegExp): Promise<void> {
  let error: Error | undefined;
  try {
    await promise;
  } catch (err) {
    error = err as Error;
  }
  expect(error, 'expected promise to reject').to.be.instanceOf(Error);
  expect(error!.message).to.match(pattern);
}

describe('UpdateNotifier', () => {
  let sandbox: sinon.SinonSandbox;
  let originalUiKind: unknown;

  beforeEach(() => {
    sandbox = sinon.createSandbox();
    originalUiKind = (vscode.env as any).uiKind;
    (vscode.env as any).uiKind = (vscode as any).UIKind.Desktop;
  });

  afterEach(() => {
    sandbox.restore();
    (vscode.env as any).uiKind = originalUiKind;
  });

  function stubConfig(settings: Record<string, unknown> = {}) {
    const updates: Array<{ key: string; value: unknown; target: unknown }> = [];
    const getConfiguration = (section?: string) => ({
      get: (key: string, defaultValue?: unknown) => {
        const full = section && !key.startsWith(`${section}.`) ? `${section}.${key}` : key;
        return full in settings ? settings[full] : defaultValue;
      },
      update: async (key: string, value: unknown, target?: unknown) => {
        settings[key] = value;
        updates.push({ key, value, target });
      },
    });
    sandbox.stub(vscode.workspace, 'getConfiguration').callsFake(getConfiguration as any);
    return { settings, updates };
  }

  it('does nothing when any gate is off', async () => {
    const { settings } = stubConfig();
    const requester = sandbox.stub();
    const info = sandbox.stub(vscode.window, 'showInformationMessage').resolves(undefined);

    const cases: Array<{
      label: string;
      settings?: Record<string, unknown>;
      options?: Parameters<typeof createContext>[0];
      uiKind?: number;
    }> = [
      {
        label: 'extension setting false',
        settings: { [CHECK_FOR_NEW_RELEASE_SETTING]: false },
      },
      {
        label: 'VS Code autoCheckUpdates false',
        settings: { 'extensions.autoCheckUpdates': false },
      },
      {
        label: 'non-production extension mode',
        options: { extensionMode: vscode.ExtensionMode.Development },
      },
      {
        label: 'installed pre-release',
        options: { version: '2.8.0-nightly.3' },
      },
      {
        label: 'web UI',
        uiKind: (vscode as any).UIKind.Web,
      },
      {
        label: 'checked less than 24h ago',
        options: { state: { [STATE_LAST_CHECK_AT]: Date.now() } },
      },
    ];

    for (const testCase of cases) {
      for (const key of Object.keys(settings)) {
        delete settings[key];
      }
      Object.assign(settings, testCase.settings ?? {});
      (vscode.env as any).uiKind = testCase.uiKind ?? (vscode as any).UIKind.Desktop;
      const { context } = createContext(testCase.options);
      await new UpdateNotifier(context, requester).checkAndNotify();
      expect(requester.called, testCase.label).to.equal(false);
      expect(info.called, testCase.label).to.equal(false);
    }
  });

  it('notifies once for a newer release and stores state', async () => {
    stubConfig();
    const { context, state } = createContext();
    const requester = sandbox.stub().resolves({
      status: 200,
      etag: 'W/"etag-1"',
      body: releasePayload('2.9.0'),
    });
    const info = sandbox.stub(vscode.window, 'showInformationMessage').resolves(undefined);

    const notifier = new UpdateNotifier(context, requester);
    await notifier.checkAndNotify();

    expect(requester.calledOnce).to.equal(true);
    expect(requester.firstCall.args[0]).to.equal(undefined);
    expect(info.calledOnce).to.equal(true);
    expect(info.firstCall.args[0]).to.equal('NexQL 2.9.0 is available (you have 2.8.0).');
    expect(info.firstCall.args.slice(1)).to.deep.equal(["What's New", 'View in Extensions', "Don't check again"]);
    expect(state.get(STATE_LAST_NOTIFIED)).to.equal('2.9.0');
    expect(state.get(STATE_LAST_ETAG)).to.equal('W/"etag-1"');
    expect(state.get(STATE_LAST_CHECK_AT)).to.be.a('number');

    // Same release again after the interval must not notify twice.
    state.set(STATE_LAST_CHECK_AT, 0);
    await notifier.checkAndNotify();
    expect(requester.calledTwice).to.equal(true);
    expect(info.calledOnce).to.equal(true);
  });

  it('sends the stored ETag and does nothing on 304', async () => {
    stubConfig();
    const { context, state } = createContext({ state: { [STATE_LAST_ETAG]: 'W/"etag-old"' } });
    const requester = sandbox.stub().resolves({ status: 304, body: '' });
    const info = sandbox.stub(vscode.window, 'showInformationMessage').resolves(undefined);

    await new UpdateNotifier(context, requester).checkAndNotify();

    expect(requester.calledOnceWith('W/"etag-old"')).to.equal(true);
    expect(info.called).to.equal(false);
    expect(state.get(STATE_LAST_ETAG)).to.equal('W/"etag-old"');
    expect(state.get(STATE_LAST_CHECK_AT)).to.be.a('number');
  });

  it('is silent on malformed payloads, errors, and non-200 responses', async () => {
    stubConfig();
    const info = sandbox.stub(vscode.window, 'showInformationMessage').resolves(undefined);
    const responses: Array<() => Promise<unknown>> = [
      async () => ({ status: 200, body: 'not json' }),
      async () => ({ status: 200, body: JSON.stringify({ tag_name: 'v2.9.0', html_url: 'https://example.com/x' }) }),
      async () => ({ status: 500, body: '' }),
      async () => {
        throw new Error('network down');
      },
    ];

    for (const respond of responses) {
      const { context, state } = createContext();
      const requester = sandbox.stub().callsFake(respond);
      await new UpdateNotifier(context, requester).checkAndNotify();
      expect(state.get(STATE_LAST_CHECK_AT)).to.be.a('number');
      expect(state.get(STATE_LAST_NOTIFIED)).to.equal(undefined);
    }
    expect(info.called).to.equal(false);
  });

  it('What\'s New opens the release page', async () => {
    stubConfig();
    const { context } = createContext();
    const requester = sandbox.stub().resolves({ status: 200, body: releasePayload('2.9.0') });
    sandbox.stub(vscode.window, 'showInformationMessage').resolves("What's New");
    const openExternal = sandbox.stub(vscode.env, 'openExternal').resolves(true);

    await new UpdateNotifier(context, requester).checkAndNotify();

    expect(openExternal.calledOnce).to.equal(true);
    expect(openExternal.firstCall.args[0].toString()).to.equal(
      'https://github.com/NexQL-OSS/core/releases/tag/v2.9.0',
    );
  });

  it('View in Extensions opens the extension in the Extensions view', async () => {
    stubConfig();
    const { context } = createContext();
    const requester = sandbox.stub().resolves({ status: 200, body: releasePayload('2.9.0') });
    sandbox.stub(vscode.window, 'showInformationMessage').resolves('View in Extensions');
    const executeCommand = sandbox.stub(vscode.commands, 'executeCommand').resolves(undefined);

    await new UpdateNotifier(context, requester).checkAndNotify();

    expect(executeCommand.calledOnceWith('extension.open', 'ric-v.postgres-explorer')).to.equal(true);
  });

  it('Don\'t check again disables the setting globally and says how to re-enable it', async () => {
    const { settings, updates } = stubConfig();
    const { context } = createContext();
    const requester = sandbox.stub().resolves({ status: 200, body: releasePayload('2.9.0') });
    const info = sandbox.stub(vscode.window, 'showInformationMessage');
    info.onFirstCall().resolves("Don't check again");
    info.onSecondCall().resolves(undefined);

    await new UpdateNotifier(context, requester).checkAndNotify();

    expect(settings[CHECK_FOR_NEW_RELEASE_SETTING]).to.equal(false);
    expect(updates[0]).to.deep.equal({
      key: CHECK_FOR_NEW_RELEASE_SETTING,
      value: false,
      target: vscode.ConfigurationTarget.Global,
    });
    expect(info.secondCall?.args[0]).to.contain('postgresExplorer.updates.checkForNewRelease');
  });

  it('forced check reports up to date when nothing newer exists', async () => {
    stubConfig();
    const { context } = createContext({
      state: {
        [STATE_LAST_CHECK_AT]: Date.now(),
        [STATE_LAST_NOTIFIED]: '2.8.0',
        [STATE_LAST_ETAG]: 'W/"stored"',
      },
    });
    const requester = sandbox.stub().resolves({ status: 200, body: releasePayload('2.8.0') });
    const info = sandbox.stub(vscode.window, 'showInformationMessage').resolves(undefined);

    await new UpdateNotifier(context, requester).checkAndNotify({ force: true });

    expect(requester.calledOnceWith(undefined)).to.equal(true);
    expect(info.calledOnceWithExactly('NexQL is up to date (2.8.0).')).to.equal(true);
  });

  it('forced check ignores the lastNotified gate and reports quiet failures', async () => {
    stubConfig();
    const { context, state } = createContext({ state: { [STATE_LAST_NOTIFIED]: '2.9.0' } });
    const requester = sandbox.stub().resolves({ status: 200, body: releasePayload('2.9.0') });
    const info = sandbox.stub(vscode.window, 'showInformationMessage').resolves(undefined);

    await new UpdateNotifier(context, requester).checkAndNotify({ force: true });
    expect(info.calledOnce).to.equal(true);
    expect(info.firstCall.args[0]).to.equal('NexQL 2.9.0 is available (you have 2.8.0).');

    const failingContext = createContext().context;
    const failingRequester = sandbox.stub().rejects(new Error('offline'));
    await new UpdateNotifier(failingContext, failingRequester).checkAndNotify({ force: true });
    expect(info.secondCall?.args[0]).to.equal('NexQL: could not check for a new release.');
    expect(state.get(STATE_LAST_NOTIFIED)).to.equal('2.9.0');
  });
});

describe('requestLatestRelease', () => {
  let sandbox: sinon.SinonSandbox;

  beforeEach(() => {
    sandbox = sinon.createSandbox();
  });

  afterEach(() => {
    sandbox.restore();
  });

  function fakeGet(respond: (res: EventEmitter & Record<string, any>) => void) {
    const req = Object.assign(new EventEmitter(), { destroy: sandbox.spy() });
    const get = sandbox.stub().callsFake((_url: string, _opts: any, cb: any) => {
      const res = Object.assign(new EventEmitter(), {
        statusCode: 200,
        headers: {},
        resume: sandbox.spy(),
        destroy: sandbox.spy(),
      });
      cb(res);
      Promise.resolve().then(() => respond(res));
      return req;
    });
    return { get, req };
  }

  it('sends the required headers, ETag, and parses the body', async () => {
    const { get } = fakeGet((res) => {
      res.headers = { etag: 'W/"new"' };
      res.emit('data', Buffer.from('{"tag_name":"v2.9.0"}'));
      res.emit('end');
    });

    const response = await requestLatestRelease('W/"old"', get as any);

    expect(get.firstCall.args[0]).to.equal(RELEASE_API_URL);
    expect(get.firstCall.args[1].headers).to.deep.equal({
      'User-Agent': 'nexql-vscode',
      Accept: 'application/vnd.github+json',
      'If-None-Match': 'W/"old"',
    });
    expect(response).to.deep.equal({ status: 200, etag: 'W/"new"', body: '{"tag_name":"v2.9.0"}' });
  });

  it('returns 304 with an empty body', async () => {
    const req = Object.assign(new EventEmitter(), { destroy: sandbox.spy() });
    const res = Object.assign(new EventEmitter(), {
      statusCode: 304,
      headers: {},
      resume: sandbox.spy(),
      destroy: sandbox.spy(),
    });
    const get = sandbox.stub().callsFake((_url: string, _opts: any, cb: any) => {
      cb(res);
      return req;
    });
    const response = await requestLatestRelease('W/"old"', get as any);
    expect(response).to.deep.equal({ status: 304, etag: 'W/"old"', body: '' });
    expect(res.resume.calledOnce).to.equal(true);
  });

  it('rejects oversized responses and destroys the request', async () => {
    const { get, req } = fakeGet((res) => {
      res.emit('data', Buffer.alloc(MAX_RELEASE_RESPONSE_BYTES + 1));
    });
    await expectRejection(requestLatestRelease(undefined, get as any), /exceeds 1 MB/);
    expect(req.destroy.called).to.equal(true);
  });

  it('times out after 8 seconds', async () => {
    const clock = sandbox.useFakeTimers();
    const { get, req } = fakeGet(() => undefined);
    const promise = requestLatestRelease(undefined, get as any);
    const assertion = expectRejection(promise, /timed out/);
    clock.tick(8000);
    await assertion;
    expect(req.destroy.called).to.equal(true);
  });
});

describe('WhatsNewManager welcome notification', () => {
  let sandbox: sinon.SinonSandbox;

  beforeEach(() => {
    sandbox = sinon.createSandbox();
    sandbox.stub(WhatsNewManager.prototype as any, 'showWhatsNew').resolves();
  });

  afterEach(() => {
    sandbox.restore();
  });

  it('shows the welcome notification on a fresh install', async () => {
    const { context } = createContext();
    const info = sandbox.stub(vscode.window, 'showInformationMessage').resolves(undefined);
    const manager = new WhatsNewManager(context, context.extensionUri);

    await manager.checkAndShow(false);

    expect(info.calledOnce).to.equal(true);
    expect(info.firstCall.args[0]).to.equal('Welcome to NexQL 2.8.0.');
    expect(info.firstCall.args.slice(1)).to.deep.equal(['Quick start', "What's New"]);
  });

  it('Quick start opens the walkthrough', async () => {
    const { context } = createContext();
    sandbox.stub(vscode.window, 'showInformationMessage').resolves('Quick start');
    const executeCommand = sandbox.stub(vscode.commands, 'executeCommand').resolves(undefined);
    const manager = new WhatsNewManager(context, context.extensionUri);

    await manager.checkAndShow(false);

    expect(
      executeCommand.calledOnceWith('workbench.action.openWalkthrough', 'ric-v.postgres-explorer#nexqlWelcome', false),
    ).to.equal(true);
  });

  it('does not show the welcome notification on an update or a manual open', async () => {
    const info = sandbox.stub(vscode.window, 'showInformationMessage').resolves(undefined);

    const update = createContext({ lastRunVersion: '2.7.0' });
    await new WhatsNewManager(update.context, update.context.extensionUri).checkAndShow(false);
    expect(info.called).to.equal(false);
    expect(update.state.get('postgres-explorer.lastRunVersion')).to.equal('2.8.0');

    const manual = createContext();
    await new WhatsNewManager(manual.context, manual.context.extensionUri).checkAndShow(true);
    expect(info.called).to.equal(false);
  });
});
