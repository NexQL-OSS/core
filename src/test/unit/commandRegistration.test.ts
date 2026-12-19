import { expect } from 'chai';
import * as fs from 'fs';
import * as path from 'path';

const root = path.resolve(__dirname, '../../..');
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));

function walkTs(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== 'test') walkTs(full, out);
    } else if (entry.name.endsWith('.ts') && !entry.name.endsWith('.d.ts')) {
      out.push(full);
    }
  }
  return out;
}


function resolveConstant(name: string): string | undefined {
  const re = new RegExp(`(?:export\\s+)?const\\s+${name}\\s*=\\s*['"]([^'"]+)['"]`);
  for (const file of walkTs(path.join(root, 'src'))) {
    const match = re.exec(fs.readFileSync(file, 'utf8'));
    if (match) return match[1];
  }
  return undefined;
}

/** Literal command ids registered by core source (command table + direct registerCommand calls). */
function coreRegisteredCommandIds(): string[] {
  const ids: string[] = [];
  const specs = fs.readFileSync(path.join(root, 'src/activation/commandSpecs.ts'), 'utf8');
  for (const match of specs.matchAll(/\bcommand:\s*'(?:([^']+))'|\bcommand:\s*([A-Za-z_][A-Za-z0-9_]*)/g)) {
    if (match[1]) {
      ids.push(match[1]);
      continue;
    }
    if (match[2] && match[2] !== 'string') {
      const resolved = resolveConstant(match[2]);
      if (resolved) ids.push(resolved);
    }
  }
  for (const file of walkTs(path.join(root, 'src'))) {
    const text = fs.readFileSync(file, 'utf8');
    for (const match of text.matchAll(/\b(?:registerCommand|registerTextEditorCommand)\s*\(\s*'([^']+)'/g)) {
      ids.push(match[1]);
    }
  }
  return ids;
}

// Commands declared here or in the pro manifest, but registered only by packages/pro.
// Keep this exact: a new core-declared command must either be registered by core or be
// explicitly listed as a Pro command.
const PRO_PROVIDED_COMMANDS: readonly string[] = [
  // AI / chat / schema designer
  'postgres-explorer.aiAssist',
  'postgres-explorer.attachToChat',
  'postgres-explorer.chatWithQuery',
  'postgres-explorer.createTableVisual',
  'postgres-explorer.importData',
  'postgres-explorer.importDbml',
  'postgres-explorer.openErd',
  'postgres-explorer.openErdMulti',
  'postgres-explorer.openRoleDesigner',
  'postgres-explorer.openSchemaDiff',
  'postgres-explorer.openSchemaDiffFromPalette',
  'postgres-explorer.openTableDesigner',
  // Dashboard / backup / workspace
  'postgres-explorer.backupDatabase',
  'postgres-explorer.openBackupWorkspace',
  'postgres-explorer.restoreDatabase',
  'postgres-explorer.showDashboard',
  'postgres-explorer.showDashboardFromPalette',
  // Query Studio
  'postgres-explorer.openQueryStudio',
  'postgres-explorer.openQueryStudioFromPalette',
  'postgres-explorer.queryStudio.cancel',
  'postgres-explorer.queryStudio.explain',
  'postgres-explorer.queryStudio.explainAnalyze',
  'postgres-explorer.queryStudio.run',
  // Licensing / audit / database index
  'postgres-explorer.audit.exportLog',
  'postgres-explorer.audit.openLog',
  'postgres-explorer.dbindex.build',
  'postgres-explorer.dbindex.clear',
  'postgres-explorer.dbindex.openPanel',
  'postgres-explorer.license.activate',
  'postgres-explorer.license.manage',
  'postgres-explorer.license.openUpgrade',
  'postgres-explorer.license.showUsage',
  // Cloud Sync
  'postgres-explorer.sync.conflicts',
  'postgres-explorer.sync.diagnostics',
  'postgres-explorer.sync.excludeItem',
  'postgres-explorer.sync.importShares',
  'postgres-explorer.sync.inviteMember',
  'postgres-explorer.sync.now',
  'postgres-explorer.sync.pause',
  'postgres-explorer.sync.preview',
  'postgres-explorer.sync.pull',
  'postgres-explorer.sync.push',
  'postgres-explorer.sync.rebuildIndex',
  'postgres-explorer.sync.repair',
  'postgres-explorer.sync.replaceLocal',
  'postgres-explorer.sync.replaceRemote',
  'postgres-explorer.sync.setup',
  'postgres-explorer.sync.share',
  'postgres-explorer.sync.shareWithTeam',
  'postgres-explorer.sync.showSecretKey',
  'postgres-explorer.sync.signOut',
  'postgres-explorer.sync.status',
  'postgres-explorer.sync.statusMenu',
];

const BUILTIN_COMMAND = /^(?:workbench|notebook|editor|vscode)\./;

function manifestReferences(): string[] {
  const refs: string[] = [];
  const contributes = manifest.contributes;
  for (const items of Object.values<Array<{ command?: string }>>(contributes.menus ?? {})) {
    for (const item of items) if (item.command) refs.push(item.command);
  }
  for (const keybinding of contributes.keybindings ?? []) {
    if (keybinding.command) refs.push(keybinding.command);
  }
  for (const welcome of contributes.viewsWelcome ?? []) {
    for (const match of String(welcome.contents ?? '').matchAll(/\(command:([^)?\s]+)/g)) refs.push(match[1]);
  }
  for (const walkthrough of contributes.walkthroughs ?? []) {
    for (const step of walkthrough.steps ?? []) {
      for (const match of String(step.description ?? '').matchAll(/\(command:([^)?\s]+)/g)) refs.push(match[1]);
      for (const event of step.completionEvents ?? []) {
        if (String(event).startsWith('onCommand:')) refs.push(String(event).slice('onCommand:'.length));
      }
    }
  }
  for (const event of manifest.activationEvents ?? []) {
    if (String(event).startsWith('onCommand:')) refs.push(String(event).slice('onCommand:'.length));
  }
  return refs;
}

describe('command registration', () => {
  const declaredIds = manifest.contributes.commands.map((c: { command: string }) => c.command);
  const declared = new Set<string>(declaredIds);
  const registeredIds = coreRegisteredCommandIds();
  const registered = new Set<string>(registeredIds);

  it('registers every core-declared command (or marks it as provided by pro)', () => {
    const missing = declaredIds.filter((id: string) => !registered.has(id) && !PRO_PROVIDED_COMMANDS.includes(id));
    expect(missing).to.deep.equal([]);
  });

  it('registers each core command at most once', () => {
    const duplicates = [...new Set(registeredIds.filter((id, i) => registeredIds.indexOf(id) !== i))];
    expect(duplicates).to.deep.equal([]);
  });

  it('only references declared extension commands from menus, keybindings, welcome, walkthroughs and activation events', () => {
    const unknown = [...new Set(manifestReferences().filter((id) => !declared.has(id) && !BUILTIN_COMMAND.test(id)))];
    expect(unknown).to.deep.equal([]);
  });
});
