import { expect } from 'chai';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const { checkVsix, reincludedModules } = require('../../../scripts/check-vsix-contents.js');

/** Minimal stored (uncompressed) zip; the checker does not verify CRCs. */
function zip(entries: Record<string, string>): Buffer {
  const locals: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const [name, content] of Object.entries(entries)) {
    const nameBytes = Buffer.from(name);
    const body = Buffer.from(content);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(body.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    const header = Buffer.alloc(46);
    header.writeUInt32LE(0x02014b50, 0);
    header.writeUInt32LE(body.length, 20);
    header.writeUInt32LE(body.length, 24);
    header.writeUInt16LE(nameBytes.length, 28);
    header.writeUInt32LE(offset, 42);
    locals.push(local, nameBytes, body);
    central.push(header, nameBytes);
    offset += local.length + nameBytes.length + body.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(entries).length, 8);
  end.writeUInt16LE(Object.keys(entries).length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

describe('check-vsix-contents', () => {
  let root: string;

  const write = (relative: string, content: string) => {
    const full = path.join(root, relative);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content);
  };

  const complete: Record<string, string> = {
    'extension.vsixmanifest': '<Identity TargetPlatform="linux-x64"/>',
    'extension/package.json': '{}',
    'extension/dist/extension.js': '',
    'extension/dist/renderer_v2.js': '',
    'extension/dist/chat-chart.js': '',
    'extension/dist/sql-results.js': '',
    'extension/dist/aws-iam.js': '',
    'extension/dist/erd-webview.js': '',
    'extension/templates/a/index.html': '',
    'extension/bin/nexql-mcp/README.md': '',
    'extension/bin/nexql-mcp/linux-x64/.gitkeep': '',
    'extension/node_modules/pg/package.json': '{}',
    'extension/node_modules/pg/lib/index.js': '',
    'extension/node_modules/@scope/native/package.json': '{}',
  };

  const check = (entries: Record<string, string>, options: object = {}): string[] => {
    const file = path.join(root, 'test.vsix');
    fs.writeFileSync(file, zip(entries));
    return checkVsix(file, { root, ...options });
  };

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'vsix-check-'));
    write(
      '.vscodeignore',
      '**\r\n!node_modules/pg/**\r\n!node_modules/@scope/**\r\n!node_modules/not-installed/**\r\n',
    );
    write('node_modules/pg/package.json', '{"main":"./lib"}');
    write('node_modules/pg/lib/index.js', '');
    write('node_modules/@scope/native/package.json', '{}');
    write('templates/a/index.html', '');
  });

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('passes a complete VSIX', () => {
    expect(check(complete, { target: 'linux-x64' })).to.deep.equal([]);
  });

  it('reports a missing module, including one found through a scope re-include', () => {
    const entries = { ...complete };
    delete entries['extension/node_modules/pg/lib/index.js'];
    delete entries['extension/node_modules/@scope/native/package.json'];
    const problems = check(entries);
    expect(problems).to.have.length(2);
    expect(problems.join('\n'))
      .to.include('runtime module pg')
      .and.include('runtime module @scope/native');
  });

  it('reports forbidden files', () => {
    const forbidden = [
      'extension/packages/pro/src/index.ts',
      'extension/src/extension.ts',
      'extension/.env.local',
      'extension/pat-open-vsx',
      'extension/bin/nexql-mcp/linux-x64/nexql-mcp',
    ];
    const problems = check({
      ...complete,
      ...Object.fromEntries(forbidden.map((name) => [name, ''])),
    });
    expect(problems).to.have.length(forbidden.length);
    forbidden.forEach((name, i) => expect(problems[i]).to.include(name));
  });

  it('requires pro bundles and pro templates for a pro VSIX', () => {
    write('packages/pro/templates/chat/index.html', '');
    const problems = check(complete, { pro: true });
    expect(problems.join('\n'))
      .to.include('dist/nexql-bot.js')
      .and.include('templates/chat/index.html');
  });

  it('reports files that package.json names but the VSIX lacks', () => {
    const manifest = {
      main: './dist/extension.js',
      contributes: {
        grammars: [{ path: './syntaxes/a.json' }],
        languages: [{ id: 'x', configuration: './language.json', icon: { light: 'l.svg', dark: 'd.svg' } }],
        commands: [{ command: 'c', icon: '$(play)' }],
      },
    };
    const entries: Record<string, string> = { ...complete, 'extension/package.json': JSON.stringify(manifest) };
    const missing = ['syntaxes/a.json', 'language.json', 'l.svg', 'd.svg'];
    expect(check(entries)).to.deep.equal(missing.map((f) => `missing file named in package.json: extension/${f}`));
    missing.forEach((f) => { entries[`extension/${f}`] = ''; });
    expect(check(entries)).to.deep.equal([]);
  });

  it('reports a wrong target platform', () => {
    expect(check(complete, { target: 'win32-x64' })).to.deep.equal([
      'VSIX is not targeted at win32-x64',
    ]);
  });

  it('rejects a re-include it cannot interpret', () => {
    expect(() => reincludedModules('!node_modules/pg/lib/*.js')).to.throw('Unsupported');
  });
});
