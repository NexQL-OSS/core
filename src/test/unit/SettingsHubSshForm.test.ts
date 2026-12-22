import { expect } from 'chai';
import * as fs from 'fs';
import * as path from 'path';
import { JSDOM, VirtualConsole } from 'jsdom';

/** The connection form's SSH part: agent or key file, and an optional jump host. */
const root = path.resolve(__dirname, '../../../templates/settings-hub');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8').replace(/<script[\s\S]*?<\/script>/g, '');
const script = fs.readFileSync(path.join(root, 'scripts.js'), 'utf8').replace('{{INITIAL_STATE}}', '{}');

describe('Settings Hub SSH form', () => {
  let dom: JSDOM;
  const $ = (id: string) => dom.window.document.getElementById(id) as any;
  const set = (id: string, value: string) => {
    $(id).value = value;
    $(id).dispatchEvent(new dom.window.Event('change'));
  };
  const read = () => JSON.parse(dom.window.eval('JSON.stringify(getConnFormData())')).ssh;

  beforeEach(() => {
    dom = new JSDOM(html, { runScripts: 'outside-only', virtualConsole: new VirtualConsole() });
    (dom.window as any).acquireVsCodeApi = () => ({
      postMessage: () => undefined,
      getState: () => undefined,
      setState: () => undefined,
    });
    dom.window.eval(script);
  });
  afterEach(() => dom.window.close());

  it('writes and reads back every SSH field', () => {
    const ssh = {
      enabled: true, host: 'inner', port: 22, username: 'me', useAgent: true,
      jump: { host: 'outer', port: 2222, username: 'hop', privateKeyPath: '/k/jump' },
    };
    dom.window.eval(`openConnEditor(${JSON.stringify({ id: '1', name: 'n', host: 'db', port: 5432, ssh })})`);
    expect(read()).to.deep.equal(ssh);
    expect($('ssh-jump-fields').hidden).to.equal(false);

    // The next connection starts clean.
    const plain = { enabled: true, host: 'h', port: 22, username: 'u', privateKeyPath: '/k/id' };
    dom.window.eval(`openConnEditor(${JSON.stringify({ id: '2', name: 'n', host: 'db', port: 5432, ssh: plain })})`);
    expect(read()).to.deep.equal(plain);
    expect($('ssh-jump-fields').hidden).to.equal(true);
  });

  it('requires a key path only when a key file is used', () => {
    $('sshEnabled').click();
    expect($('sshKeyPath').required).to.equal(true);
    expect($('sshJumpHost').required).to.equal(false);
    set('sshAuth', 'agent');
    expect($('sshKeyPath').required).to.equal(false);
    expect($('sshKeyPathGroup').hidden).to.equal(true);
    $('sshJumpEnabled').click();
    expect([$('sshJumpHost').required, $('sshJumpKeyPath').required]).to.deep.equal([true, true]);
    $('sshEnabled').click();
    expect([$('sshHost').required, $('sshJumpHost').required, $('sshJumpKeyPath').required]).to.deep.equal([false, false, false]);
    expect(read()).to.equal(undefined);
  });
});
