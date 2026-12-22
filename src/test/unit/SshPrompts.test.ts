import { expect } from 'chai';
import * as sinon from 'sinon';
import * as vscode from 'vscode';
import { createSshPrompts, DECLINE_MEMORY_MS } from '../../services/ssh/sshPrompts';

describe('SSH prompts', () => {
  const details = {
    host: 'bastion',
    port: 22,
    keyType: 'ssh-ed25519',
    fingerprint: 'SHA256:new',
    knownFingerprints: ['SHA256:old'],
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

  it('shows both fingerprints in a modal whose default button is Cancel', async () => {
    const show = sandbox.stub(vscode.window, 'showWarningMessage').callsFake((async (...args: unknown[]) => args[3]) as never);
    expect(await make().confirmChangedHostKey(details)).to.equal(true);
    const [message, options, first] = show.firstCall.args as unknown as [string, vscode.MessageOptions, vscode.MessageItem];
    expect(message).to.contain('bastion:22');
    expect(options.modal).to.equal(true);
    expect(options.detail).to.contain('SHA256:old').and.to.contain('SHA256:new');
    expect(first).to.deep.equal({ title: 'Cancel', isCloseAffordance: true });
  });

  it('asks once for parallel connections and not again right after Cancel', async () => {
    const clock = sandbox.useFakeTimers({ now: 1_000_000, toFake: ['Date'] });
    const show = sandbox.stub(vscode.window, 'showWarningMessage').resolves(undefined as never);
    const prompts = make();
    const answers = await Promise.all([prompts.confirmChangedHostKey(details), prompts.confirmChangedHostKey(details)]);
    expect(answers).to.deep.equal([false, false]);
    expect(await prompts.confirmChangedHostKey(details)).to.equal(false);
    expect(show.callCount).to.equal(1);
    // Another key is another question.
    await prompts.confirmChangedHostKey({ ...details, fingerprint: 'SHA256:third' });
    expect(show.callCount).to.equal(2);
    clock.tick(DECLINE_MEMORY_MS + 1);
    await prompts.confirmChangedHostKey(details);
    expect(show.callCount).to.equal(3);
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
