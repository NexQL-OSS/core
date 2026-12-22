import { expect } from 'chai';
import * as fs from 'fs';
import * as path from 'path';

const manifest = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../../package.json'), 'utf8'));

// Sync is not end-to-end encrypted and has no vault or consumer-drive backends.
const BANNED_SYNC_CLAIMS = [
  /\bvault/i,
  /secret[\s_-]?key/i,
  /end[\s-]+to[\s-]+end/i,
  /\be2ee?\b/i,
  /\bencrypt\w*[^.\n]{0,60}\bsync|\bsync\w*\b[^.\n]{0,60}\bencrypt/i,
  /\bgist\b|one\s?drive|google\s?drive/i,
  /passwords? \(?opt-in|optionally passwords?/i,
];

function bannedSyncClaims(text: string): string[] {
  return text
    .split('\n')
    .filter((line) => BANNED_SYNC_CLAIMS.some((claim) => claim.test(line)))
    .map((line) => line.trim());
}

function syncManifestText(pkg: any): string {
  const { configuration, commands, walkthroughs } = pkg.contributes;
  const settings = Object.entries(configuration.properties).filter(([key]) => key.startsWith('postgresExplorer.sync.'));
  // Titles only: the sync.showSecretKey command ID is kept for existing keybindings.
  const syncCommands = commands
    .filter((c: { command: string }) => c.command.startsWith('postgres-explorer.sync.'))
    .map((c: { title: string; category: string }) => [c.category, c.title]);
  const syncWalkthroughs = walkthroughs.filter((w: { id: string }) => /sync/i.test(w.id));
  return JSON.stringify([settings, syncCommands, syncWalkthroughs], null, 2).replace(/\\n/g, ' ');
}

function duplicates(keys: string[]): string[] {
  return [...new Set(keys.filter((key, i) => keys.indexOf(key) !== i))];
}

describe('package.json contributions', () => {
  it('declares each menu entry once', () => {
    const repeated = Object.entries<object[]>(manifest.contributes.menus).flatMap(([menu, items]) =>
      duplicates(items.map((item) => JSON.stringify(Object.entries(item).sort()))).map((key) => `${menu}: ${key}`),
    );
    expect(repeated).to.deep.equal([]);
  });

  it('declares each command once', () => {
    expect(duplicates(manifest.contributes.commands.map((c: { command: string }) => c.command))).to.deep.equal([]);
  });

  it('does not reference the unregistered postgres-explorer.exportData command', () => {
    const root = path.resolve(__dirname, '../../..');
    const files: string[] = [path.join(root, 'package.json')];
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          if (entry.name !== 'test' && entry.name !== 'node_modules') {
            walk(full);
          }
        } else if (entry.name.endsWith('.ts') || entry.name.endsWith('.js')) {
          files.push(full);
        }
      }
    };
    walk(path.join(root, 'src'));
    const offenders = files
      .filter((file) => fs.readFileSync(file, 'utf8').includes('postgres-explorer.exportData'))
      .map((file) => path.relative(root, file));
    expect(offenders).to.deep.equal([]);
  });

  it('makes no false encryption or backend claim about sync', () => {
    const root = path.resolve(__dirname, '../../..');
    const read = (dir: string, match: RegExp) =>
      fs.readdirSync(path.join(root, dir))
        .filter((name) => match.test(name))
        .map((name) => [`${dir}/${name}`, fs.readFileSync(path.join(root, dir, name), 'utf8')]);
    const sources = [
      ['package.json', syncManifestText(manifest)],
      ...read('walkthroughs', /sync/),
      ...read('templates/settings-hub', /\.(html|js)$/),
    ];
    const offenders = sources.flatMap(([file, text]) => bannedSyncClaims(text).map((line) => `${file}: ${line}`));
    expect(offenders).to.deep.equal([]);
  });

  it('tells false sync claims apart from true SecretStorage statements', () => {
    for (const claim of ['E2E-encrypted sync', 'Encrypted, automatic multi-device sync', 'your encrypted vault', 'secret key', 'sync via Gist', 'username (passwords opt-in)']) {
      expect(bannedSyncClaims(claim), claim).to.have.length(1);
    }
    expect(bannedSyncClaims('Your password is kept in VS Code Secret Storage, encrypted by the OS keychain.')).to.deep.equal([]);
  });

  it('does not contribute the development-only license settings', () => {
    const settings = Object.keys(manifest.contributes.configuration.properties);
    expect(settings.filter((key) => key.startsWith('postgresExplorer.license.'))).to.deep.equal([]);
  });
});
