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

  it('does not contribute the development-only license settings', () => {
    const settings = Object.keys(manifest.contributes.configuration.properties);
    expect(settings.filter((key) => key.startsWith('postgresExplorer.license.'))).to.deep.equal([]);
  });
});
