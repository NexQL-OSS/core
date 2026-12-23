import { expect } from 'chai';
import * as sinon from 'sinon';
import * as vscode from 'vscode';
import { runSshInBackground } from '../../services/ssh/sshContext';
import { createSshPrompts, DECLINE_MEMORY_MS } from '../../services/ssh/sshPrompts';

describe('SSH prompts', () => {
  const details = {
    host: 'bastion',
    port: 22,
    keyType: 'ssh-ed25519',
    fingerprint: 'SHA256:new',
  };
  let sandbox: sinon.SinonSandbox;
  let store: Map<string, string>;
  const make = () =>
    createSshPrompts({
      get: async (k: string) => store.get(k),
      store: async (k: string, v: string) => void store.set(k, v),
      delete: async (k: string) => void store.delete(k),
    } as unknown as vscode.SecretStorage);

  beforeEach(() => {
    sandbox = sinon.createSandbox();
    store = new Map();
  });
  afterEach(() => sandbox.restore());

  const stubDialog = (answer: 'accept' | 'cancel') =>
    sandbox.stub(vscode.window, 'showWarningMessage').callsFake((async (...args: unknown[]) =>
      answer === 'accept' ? args[3] : undefined) as never);

  it('shows the fingerprint and key type in a modal whose default button is Cancel', async () => {
    const show = stubDialog('accept');
    expect(await make().confirmUnknownHostKey(details)).to.equal(true);
    const [message, options, first] = show.firstCall.args as unknown as [string, vscode.MessageOptions, vscode.MessageItem];
    expect(message).to.contain('bastion:22');
    expect(options.modal).to.equal(true);
    expect(options.detail).to.contain('SHA256:new').and.to.contain('ssh-ed25519');
    expect(first).to.deep.equal({ title: 'Cancel', isCloseAffordance: true });
  });

  it('asks once for parallel connections and not again right after Cancel', async () => {
    const clock = sandbox.useFakeTimers({ now: 1_000_000, toFake: ['Date'] });
    const show = stubDialog('cancel');
    const prompts = make();
    const answers = await Promise.all([prompts.confirmUnknownHostKey(details), prompts.confirmUnknownHostKey(details)]);
    expect(answers).to.deep.equal([false, false]);
    expect(await prompts.confirmUnknownHostKey(details)).to.equal(false);
    expect(show.callCount).to.equal(1);
    // Another host is another question.
    await prompts.confirmUnknownHostKey({ ...details, host: 'jump' });
    expect(show.callCount).to.equal(2);
    clock.tick(DECLINE_MEMORY_MS + 1);
    await prompts.confirmUnknownHostKey(details);
    expect(show.callCount).to.equal(3);
  });

  it('gives background work one notice per host, whose button asks the question', async () => {
    const dialog = stubDialog('accept');
    let click: (label: string | undefined) => void = () => undefined;
    const info = sandbox
      .stub(vscode.window, 'showInformationMessage')
      .callsFake((() => new Promise((resolve) => (click = resolve))) as never);
    const prompts = make();
    let records = 0;
    runSshInBackground(() => {
      prompts.offerUnknownHostKey(details, () => records++);
      prompts.offerUnknownHostKey(details, () => records++);
    });
    expect(info.callCount).to.equal(1);
    expect(info.firstCall.args[0]).to.contain('bastion:22').and.to.contain('not known yet');
    expect(dialog.callCount).to.equal(0);

    click('Review Key');
    await new Promise((r) => setImmediate(r));
    expect(dialog.callCount).to.equal(1);
    expect(records).to.equal(1);
  });

  it('offers the forget command for a changed key only when NexQL holds it', async () => {
    const error = sandbox.stub(vscode.window, 'showErrorMessage').callsFake((async (_m: string, label?: string) => label) as never);
    const run = sandbox.stub(vscode.commands, 'executeCommand').resolves(undefined);
    const prompts = make();
    const changed = { ...details, knownFingerprints: ['SHA256:old'], message: 'changed', ownEntry: false };
    prompts.reportChangedHostKey(changed);
    expect(error.firstCall.args).to.deep.equal(['changed']);
    prompts.reportChangedHostKey({ ...changed, ownEntry: true });
    await new Promise((r) => setImmediate(r));
    expect(run.args).to.deep.equal([['postgres-explorer.ssh.forgetHostKey', 'bastion', 22]]);
    runSshInBackground(() => {
      prompts.reportChangedHostKey(changed);
      prompts.reportChangedHostKey(changed);
    });
    expect(error.callCount).to.equal(3);
  });

  it('hides the passphrase while typing and keeps it only in secret storage', async () => {
    const input = sandbox.stub(vscode.window, 'showInputBox').resolves('pass');
    const prompts = make();
    expect(await prompts.askPassphrase('/k/id', false)).to.equal('pass');
    expect(input.firstCall.args[0]?.password).to.equal(true);
    await prompts.savePassphrase('/k/id', 'pass');
    expect(await prompts.getSavedPassphrase('/k/id')).to.equal('pass');
    expect(await prompts.getSavedPassphrase('/k/other')).to.equal(undefined);
    expect([...store.keys()][0]).to.not.contain('/k/id');
    await prompts.forgetPassphrase('/k/id');
    expect(store.size).to.equal(0);
  });
});
