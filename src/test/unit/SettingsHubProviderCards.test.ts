import { expect } from 'chai';
import * as fs from 'fs';
import * as path from 'path';
import { JSDOM, VirtualConsole } from 'jsdom';

/** Cards the host describes as data must behave like the hand-written ones. */
const root = path.resolve(__dirname, '../../../templates/settings-hub');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8').replace(/<script[\s\S]*?<\/script>/g, '');
const script = fs.readFileSync(path.join(root, 'scripts.js'), 'utf8').replace('{{INITIAL_STATE}}', '{}');

const link = { url: 'https://example.com', text: 'Get key' };
const CARDS = [
  { id: 'groq', kind: 'cloud', label: 'Groq', icon: '⚡', link, note: '', fields: [], key: 'required', modelPlaceholder: 'pick' },
  { id: 'cloudflare', kind: 'cloud', label: 'Cloudflare', icon: 'x', link, note: '<b>note</b>', key: 'required', modelPlaceholder: '',
    fields: [{ key: 'accountId', label: 'Account ID', type: 'text', required: true }] },
  { id: 'vllm', kind: 'local', label: 'vLLM', icon: 'x', link, note: '', key: 'optional', modelPlaceholder: '',
    fields: [{ key: 'endpoint', label: 'Endpoint', type: 'text', placeholder: 'http://localhost:8000/v1' }] },
  { id: 'freehand', kind: 'cli', label: 'Freehand', icon: 'x', link, note: '', key: 'none', modelPlaceholder: 'auto',
    fields: [{ key: 'allowUnrestricted', label: 'I understand', type: 'checkbox', required: true }] },
];

describe('Settings Hub provider cards', () => {
  let dom: JSDOM;
  let posted: any[];
  const $ = (id: string) => dom.window.document.getElementById(id) as any;
  const load = (settings: object) =>
    dom.window.dispatchEvent(new dom.window.MessageEvent('message', {
      data: { type: 'ai/settings', settings: { notebookProvider: 'groq', notebookModel: 'm', chatProvider: 'vllm', chatModel: '', apiKeysConfigured: {}, ...settings } },
    }));

  beforeEach(() => {
    posted = [];
    dom = new JSDOM(html, { runScripts: 'outside-only', virtualConsole: new VirtualConsole() });
    (dom.window as any).acquireVsCodeApi = () => ({ postMessage: (m: unknown) => posted.push(m), getState: () => undefined, setState: () => undefined });
    dom.window.eval(script);
  });
  afterEach(() => dom.window.close());

  const save = () => {
    posted.length = 0;
    $('aiSaveBtn').click();
    return posted.find((m) => m.command === 'ai/save').settings;
  };

  it('draws each card once, in the tab of its kind, with named controls', () => {
    load({ providerCards: CARDS });
    load({ providerCards: CARDS });
    expect($('card-groq').parentElement.id).to.equal('hub-tab-cloud');
    expect($('card-freehand').parentElement.id).to.equal('hub-tab-platform');
    expect($('card-vllm').nextElementSibling.id).to.equal('card-custom');
    expect(dom.window.document.querySelectorAll('#card-groq')).to.have.length(1);
    for (const input of dom.window.document.querySelectorAll('#card-cloudflare input, #card-freehand input')) {
      expect(dom.window.document.querySelector(`label[for="${input.id}"]`), input.id).to.not.equal(null);
    }
    expect($('card-cloudflare').querySelector('b'), 'text is never parsed as HTML').to.equal(null);
    expect([...$('defaultChatProvider').options].map((o: any) => o.value)).to.include.members(CARDS.map((c) => c.id));
  });

  it('fills, saves and tests the options and keys', () => {
    load({ providerCards: CARDS, providerOptions: { vllm: { endpoint: 'http://h/v1' } }, apiKeysConfigured: { groq: true } });
    expect($('option-vllm-endpoint').value).to.equal('http://h/v1');
    expect($('status-icon-groq').className).to.contain('ok');
    expect($('model-groq').value).to.equal('m');
    $('option-cloudflare-accountId').value = ' abc ';
    $('apiKey-cloudflare').value = 'tok';
    $('apiKey-vllm').value = 'opt';
    const saved = save();
    expect(saved.providerOptions).to.deep.equal({ cloudflare: { accountId: 'abc' }, vllm: { endpoint: 'http://h/v1' } });
    expect(saved.apiKeys).to.deep.equal({ cloudflare: 'tok', vllm: 'opt' });

    dom.window.document.querySelector<HTMLButtonElement>('.ai-test-btn[data-provider="cloudflare"]')!.click();
    const test = posted.find((m) => m.command === 'ai/test').settings;
    expect(test).to.deep.include({ provider: 'cloudflare', apiKey: 'tok' });
    expect(test.providerOptions.cloudflare).to.deep.equal({ accountId: 'abc' });
    dom.window.document.querySelector<HTMLButtonElement>('.list-models-btn[data-provider="vllm"]')!.click();
    expect(posted.filter((m) => m.command === 'ai/listModels').pop().settings).to.deep.include({ provider: 'vllm', apiKeys: { vllm: 'opt' } });
  });

  it('offers a provider as ready only when its setup is complete', () => {
    load({ providerCards: CARDS });
    const group = (id: string) => [...$('defaultChatProvider').options].find((o: any) => o.value === id).parentElement.label;
    expect(group('vllm')).to.equal('Ready to Use');
    expect(group('freehand')).to.equal('Requires Configuration');
    $('option-freehand-allowUnrestricted').checked = true;
    $('option-freehand-allowUnrestricted').dispatchEvent(new dom.window.Event('change', { bubbles: true }));
    expect(group('freehand')).to.equal('Ready to Use');
  });

  it('does not touch stored options when the host sent no cards', () => {
    load({});
    expect(save()).to.not.have.property('providerOptions');
  });
});
