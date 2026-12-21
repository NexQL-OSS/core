import { expect } from 'chai';
import * as fs from 'fs';
import * as path from 'path';

const root = path.resolve(__dirname, '../../..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const declared = new Set<string>(pkg.contributes.commands.map((c: { command: string }) => c.command));
const BUILTIN = new Set(['workbench.action.openWalkthrough']);

type Welcome = { view: string; contents: string; when?: string };
const welcomes: Welcome[] = pkg.contributes.viewsWelcome.filter((w: Welcome) => w.view === 'postgresExplorer');

describe('Connections empty-state welcome', () => {
  it('links only declared commands or known builtins', () => {
    for (const w of welcomes) {
      for (const m of w.contents.matchAll(/\(command:([\w.-]+)/g)) {
        expect(declared.has(m[1]) || BUILTIN.has(m[1]), m[1]).to.equal(true);
      }
    }
  });

  it('has exactly one unconditional entry, with add-connection first', () => {
    const always = welcomes.filter((w) => !w.when);
    expect(always).to.have.length(1);
    const firstCommand = /\(command:([\w.-]+)/.exec(always[0].contents);
    expect(firstCommand?.[1]).to.equal('postgres-explorer.addConnection');
  });

  it('hides the Desktop link in web hosts', () => {
    const desktop = welcomes.find((w) => w.contents.includes('command:postgres-explorer.openDesktopDownload'));
    expect(desktop?.when).to.equal('!isWeb');
  });

  it('uses https for external links', () => {
    for (const w of welcomes) {
      for (const m of w.contents.matchAll(/\((https?:\/\/[^)]+)\)/g)) {
        expect(m[1].startsWith('https://'), m[1]).to.equal(true);
      }
    }
  });
});
