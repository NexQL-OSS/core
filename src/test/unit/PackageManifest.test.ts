import { expect } from 'chai';
import * as fs from 'fs';
import * as path from 'path';

const manifest = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../../package.json'), 'utf8'));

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

  it('does not contribute the development-only license settings', () => {
    const settings = Object.keys(manifest.contributes.configuration.properties);
    expect(settings.filter((key) => key.startsWith('postgresExplorer.license.'))).to.deep.equal([]);
  });
});
