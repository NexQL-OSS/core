import { expect } from 'chai';
import * as fs from 'fs';
import * as path from 'path';
import { JSDOM, VirtualConsole } from 'jsdom';

/** Changes from the sync server that failed on this device are listed with a Retry button. */
const root = path.resolve(__dirname, '../../../templates/settings-hub');
const html = fs
  .readFileSync(path.join(root, 'index.html'), 'utf8')
  .replace(/<script[\s\S]*?<\/script>/g, '');
const script = fs
  .readFileSync(path.join(root, 'scripts.js'), 'utf8')
  .replace('{{INITIAL_STATE}}', '{}');

describe('Settings Hub blocked sync items', () => {
  let dom: JSDOM;
  let posted: any[];
  const $ = (id: string) => dom.window.document.getElementById(id) as any;
  const send = (data: object) =>
    dom.window.dispatchEvent(new dom.window.MessageEvent('message', { data }));
  const state = (blocked: object[], more = {}) =>
    send({
      type: 'sync/state',
      sync: {
        featureEnabled: true,
        configured: true,
        status: 'synced',
        conflicts: 0,
        flags: {},
        tier: 'sponsor',
        blocked,
        ...more,
      },
    });

  beforeEach(() => {
    posted = [];
    dom = new JSDOM(html, { runScripts: 'outside-only', virtualConsole: new VirtualConsole() });
    (dom.window as any).acquireVsCodeApi = () => ({
      postMessage: (m: unknown) => posted.push(m),
      getState: () => undefined,
      setState: () => undefined,
    });
    dom.window.eval(script);
  });
  afterEach(() => dom.window.close());

  it('lists the items as text, retries on request and hides again', () => {
    state([
      {
        id: 'q',
        kind: 'query',
        name: '<b>Orders</b>',
        reason: 'storage is full',
        op: 'upsert',
        at: 1,
      },
      { id: 'n', kind: 'notebook', name: 'Audit', reason: 'file is locked', op: 'delete', at: 1 },
    ]);
    expect($('syncBlockedCard').hidden).to.equal(false);
    const rows = [...$('syncBlockedList').children].map((r: any) => r.textContent);
    expect(rows).to.have.length(2);
    expect(rows[0]).to.contain('<b>Orders</b>').and.contain('storage is full').and.contain('saved');
    expect(rows[1]).to.contain('Audit').and.contain('deleted');

    $('syncBlockedRetryBtn').click();
    expect(posted).to.deep.include({ command: 'sync/retryBlocked' });

    state([], { status: 'syncing' });
    expect($('syncBlockedCard').hidden).to.equal(true);
  });

  it('does not report a run with blocked items as fully in sync', () => {
    send({
      type: 'sync/runComplete',
      result: { conflicts: 0, skipped: 0, blocked: 2, heldDeletes: 6 },
    });
    expect($('syncRunMessage').textContent).to.equal(
      '6 deletes waiting for your answer. 2 not applied on this device.',
    );
  });
});
