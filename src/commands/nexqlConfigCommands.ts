import * as vscode from 'vscode';
import {
  appendWorkspaceConnection,
  getStoredConnections,
  writeConnectionsToWorkspace,
  ConnectionInfo,
} from '../features/connections/connectionStore';
import {
  exportToToml,
  NEXQL_CONFIG_RELATIVE_PATH,
} from '../features/connections/nexqlConfig';
import {
  changedFields,
  ConfigFileError,
  contentHash,
  getLinks,
  loadProfiles,
  MAX_PROFILES,
  passwordMustBeDropped,
  plain,
  PlanItem,
  planProfiles,
  ProfileLink,
  readConfigFile,
  saveLinks,
} from '../features/connections/workspaceProfiles';
import { ConnectionManager } from '../services/ConnectionManager';
import { SecretStorageService } from '../services/SecretStorageService';
import { DatabaseTreeProvider } from '../providers/DatabaseTreeProvider';
import { ErrorHandlers } from './helper';

function workspaceConfigUri(): vscode.Uri | undefined {
  const folder = vscode.workspace.workspaceFolders?.[0];
  return folder ? vscode.Uri.joinPath(folder.uri, NEXQL_CONFIG_RELATIVE_PATH) : undefined;
}

async function readText(uri: vscode.Uri): Promise<string | undefined> {
  try {
    return Buffer.from(await vscode.workspace.fs.readFile(uri)).toString('utf8');
  } catch {
    return undefined;
  }
}

export async function cmdExportConnectionsToNexqlConfig(): Promise<void> {
  try {
    const target = workspaceConfigUri();
    if (!target) {
      vscode.window.showWarningMessage('Open a workspace folder to write .nexql/config.toml.');
      return;
    }
    const conns = getStoredConnections();
    if (!conns.length) {
      vscode.window.showInformationMessage('No saved connections to export.');
      return;
    }
    const picks = await vscode.window.showQuickPick(
      conns.map((c) => ({
        label: c.name || `${c.host}:${c.port}`,
        description: `${c.host}:${c.port}/${c.database ?? ''}`,
        picked: true,
        conn: c,
      })),
      { canPickMany: true, title: 'Export connections to .nexql/config.toml', placeHolder: 'Passwords and SSH keys are never exported' },
    );
    if (!picks?.length) {
      return;
    }

    const existingText = await readText(target);
    let mode: 'merge' | 'replace' = 'replace';
    if (existingText !== undefined) {
      const choice = await vscode.window.showQuickPick(
        [
          { label: 'Merge', description: 'Keep existing profiles; overwrite same-named ones', mode: 'merge' as const },
          { label: 'Replace', description: 'Replace all existing profiles', mode: 'replace' as const },
        ],
        { title: '.nexql/config.toml already exists' },
      );
      if (!choice) {
        return;
      }
      mode = choice.mode;
    }

    const access = await vscode.window.showQuickPick(
      [
        { label: 'Read-only for AI assistants', description: 'Recommended. access_mode = "read"', allowAgentWrites: false },
        { label: 'Allow AI assistants to write', description: 'access_mode = "write" for connections that are not read-only', allowAgentWrites: true },
      ],
      { title: 'What may AI assistants do with these connections in nexql-mcp?' },
    );
    if (!access) {
      return;
    }

    const text = exportToToml(picks.map((p) => p.conn), { existingText, mode, allowAgentWrites: access.allowAgentWrites });
    await vscode.workspace.fs.createDirectory(vscode.Uri.joinPath(target, '..'));
    await vscode.workspace.fs.writeFile(target, Buffer.from(text, 'utf8'));
    const open = await vscode.window.showInformationMessage(
      `Exported ${picks.length} connection(s) to ${NEXQL_CONFIG_RELATIVE_PATH} (no secrets).`,
      'Open',
    );
    if (open) {
      await vscode.window.showTextDocument(target);
    }
  } catch (err: unknown) {
    await ErrorHandlers.handleCommandError(err, 'export connections to .nexql/config.toml');
  }
}

/** A config file that was read and parsed. */
export interface ConfigSource {
  file: string;
  /** Workspace folder name, set when there is more than one folder. */
  folder?: string;
  hash: string;
  profiles: ReturnType<typeof loadProfiles>['profiles'];
  total: number;
}

function toSource(uri: vscode.Uri, text: string, folder?: string): ConfigSource {
  return { file: uri.toString(), folder, hash: contentHash(text), ...loadProfiles(text) };
}

/** The config file of every workspace folder. Refused files are reported, not thrown. */
export async function readWorkspaceSources(onError: (message: string) => void): Promise<ConfigSource[]> {
  const folders = vscode.workspace.workspaceFolders ?? [];
  const sources: ConfigSource[] = [];
  for (const folder of folders) {
    const uri = vscode.Uri.joinPath(folder.uri, NEXQL_CONFIG_RELATIVE_PATH);
    const name = folders.length > 1 ? folder.name : undefined;
    try {
      const text = await readConfigFile(uri, folder.uri);
      if (text !== undefined) {
        sources.push(toSource(uri, text, name));
      }
    } catch (error) {
      const reason = error instanceof ConfigFileError ? error.message : 'The config file could not be read.';
      onError(name ? `${plain(name)}: ${reason}` : reason);
    }
  }
  return sources;
}

/** Plan every source, and remember the connections that turn out to be saved already. */
export async function planSources(context: vscode.ExtensionContext, sources: ConfigSource[]): Promise<PlanItem[]> {
  const connections = getStoredConnections();
  const links = getLinks(context);
  const items = sources.flatMap((s) => planProfiles(s.file, s.profiles, connections, links));
  const saved = items.flatMap((i) => (i.kind === 'saved' ? [i.link] : []));
  if (saved.length) {
    await saveLinks(context, saved);
  }
  return items;
}

type Actionable = Exclude<PlanItem, { kind: 'saved' }>;

/** The connection as it would be saved. */
const outcome = (item: Actionable): Omit<ConnectionInfo, 'id'> =>
  item.kind === 'update' ? item.merged : item.profile.connection;

const needsNewPassword = (item: Actionable): boolean =>
  item.kind === 'update' && passwordMustBeDropped(item.current, item.merged);

const address = (c: Omit<ConnectionInfo, 'id'>) =>
  plain(`${c.username ? `${c.username}@` : ''}${c.host}:${c.port}/${c.database ?? ''}`);

/** Everything the user should know before accepting, one fact per entry. */
function facts(item: Actionable): string[] {
  const c = outcome(item);
  const hop = (h: { host: string; port: number; username: string }) => plain(`${h.username}@${h.host}:${h.port}`);
  const lines: string[] = [];
  if (needsNewPassword(item)) {
    lines.push('The server or its security changes: the saved password is removed and asked again');
  }
  if (c.ssh?.enabled) {
    lines.push(`SSH host: ${hop(c.ssh)}`);
    if (c.ssh.jump) {
      lines.push(`jump host: ${hop(c.ssh.jump)}`);
    }
  }
  if (item.kind === 'update') {
    lines.push(...changedFields(item.current, item.merged).map((f) => `${f.label}: ${f.from} → ${f.to}`));
  }
  // These make the extension read local files or set server options.
  const local = { sslkey: c.sslKeyPath, sslcert: c.sslCertPath, sslrootcert: c.sslRootCertPath, options: c.options };
  for (const [label, value] of Object.entries(local)) {
    if (value) {
      lines.push(`${label}: ${plain(value)}`);
    }
  }
  lines.push(...item.profile.warnings.map((w) => plain(w)));
  return lines;
}

const summary = (item: Actionable): string =>
  `${address(outcome(item))} · ${outcome(item).readOnlyMode ? 'read-only' : 'read and write'}`;

let reviewing = false;

/** Show what the files hold, let the user pick, then add or update only that. */
export async function reviewProfiles(
  context: vscode.ExtensionContext,
  databaseTreeProvider: DatabaseTreeProvider,
  sources: ConfigSource[],
): Promise<void> {
  if (reviewing) {
    return;
  }
  reviewing = true;
  try {
    const items = await planSources(context, sources);
    if (!items.length) {
      vscode.window.showInformationMessage('No [profiles] found in the config file.');
      return;
    }
    const actionable = items.filter((i): i is Actionable => i.kind !== 'saved');
    if (!actionable.length) {
      vscode.window.showInformationMessage(`All ${items.length} connection(s) are already saved. Nothing to change.`);
      return;
    }
    const folderOf = (file: string) => sources.find((s) => s.file === file)?.folder;
    const hidden = sources.reduce((n, s) => n + Math.max(0, s.total - MAX_PROFILES), 0);
    const picks = await vscode.window.showQuickPick(
      actionable.map((item) => ({
        label: plain(item.profile.name, 100),
        description: [item.kind, folderOf(item.file) && plain(folderOf(item.file), 60), summary(item)]
          .filter(Boolean)
          .join(' · '),
        detail: facts(item).join(' | ') || undefined,
        picked: !needsNewPassword(item),
        item,
      })),
      {
        canPickMany: true,
        ignoreFocusOut: true,
        title: 'Workspace connections (from .nexql/config.toml)',
        placeHolder: hidden
          ? `Only the first ${MAX_PROFILES} profiles of a file are shown (${hidden} left out)`
          : 'Pick the connections to add or update. Nothing connects now.',
      },
    );
    if (!picks?.length) {
      return;
    }
    const chosen = picks.map((p) => p.item);
    // The list cuts long lines off, so the full values are confirmed here.
    const confirm = await vscode.window.showWarningMessage(
      `Save ${chosen.length} connection(s) from this file?`,
      {
        modal: true,
        detail: chosen
          .map((i) => [`${plain(i.profile.name, 100)} (${i.kind}): ${summary(i)}`, ...facts(i)].join('\n  '))
          .join('\n\n'),
      },
      'Save',
    );
    if (confirm !== 'Save') {
      return;
    }
    await applyItems(context, databaseTreeProvider, chosen);
  } finally {
    reviewing = false;
  }
}

async function askPassword(conn: Omit<ConnectionInfo, 'id'>): Promise<string | undefined> {
  const via = conn.ssh?.enabled ? ` through SSH host ${plain(conn.ssh.host)}` : '';
  return vscode.window.showInputBox({
    title: `Password for "${plain(conn.name, 100)}"`,
    prompt: `${address(conn)}${via} - leave empty to set it later`,
    password: true,
    ignoreFocusOut: true,
  });
}

async function applyItems(
  context: vscode.ExtensionContext,
  databaseTreeProvider: DatabaseTreeProvider,
  items: Actionable[],
): Promise<void> {
  const secrets = SecretStorageService.getInstance(context);
  const names = new Set(getStoredConnections().map((c) => c.name));
  let added = 0;
  let updated = 0;
  for (const item of items) {
    let link: ProfileLink;
    if (item.kind === 'update') {
      const next = { ...item.merged };
      const drop = needsNewPassword(item);
      if (drop) {
        // Before the new address is saved, so the old password can never reach it.
        delete next.password;
        await secrets.deletePassword(next.id);
      }
      await writeConnectionsToWorkspace(
        context,
        getStoredConnections().map((c) => (c.id === next.id ? next : c)),
      );
      await ConnectionManager.getInstance().closeAllConnectionsById(next.id);
      if (drop) {
        const password = await askPassword(next);
        if (password) {
          await secrets.setPassword(next.id, password);
        }
      }
      link = { ...item.link, snapshot: item.profile.connection };
      updated++;
    } else {
      let name = plain(item.profile.name, 100);
      while (names.has(name)) {
        const renamed = await vscode.window.showInputBox({
          title: `"${name}" already exists`,
          prompt: 'Enter a new name, or leave empty to skip this connection',
          value: `${name} (imported)`,
          ignoreFocusOut: true,
        });
        name = renamed?.trim() ?? '';
        if (!name) {
          break;
        }
      }
      if (!name) {
        continue;
      }
      const id = `nexql-${Date.now()}-${added}`;
      const info: ConnectionInfo = { ...item.profile.connection, id, name };
      const password = await askPassword(info);
      await appendWorkspaceConnection(context, info);
      if (password) {
        await secrets.setPassword(id, password);
      }
      names.add(name);
      link = { file: item.file, profile: item.profile.name, connectionId: id, snapshot: item.profile.connection };
      added++;
    }
    // Saved one at a time, so a failure later does not lead to duplicates.
    await saveLinks(context, [link]);
  }
  databaseTreeProvider.refresh();
  vscode.window.showInformationMessage(`Imported ${added} connection(s), updated ${updated}.`);
}

export async function cmdImportConnectionsFromNexqlConfig(
  context: vscode.ExtensionContext,
  databaseTreeProvider: DatabaseTreeProvider,
): Promise<void> {
  try {
    if (!vscode.workspace.isTrusted) {
      vscode.window.showWarningMessage('Trust this workspace before importing connections.');
      return;
    }
    const errors: string[] = [];
    const sources = await readWorkspaceSources((m) => errors.push(m));
    if (errors.length) {
      vscode.window.showErrorMessage(errors.join(' '));
    } else if (!sources.length) {
      const picked = await vscode.window.showOpenDialog({
        canSelectMany: false,
        filters: { TOML: ['toml'] },
        title: 'Select a nexql-mcp config.toml',
      });
      if (!picked?.[0]) {
        return;
      }
      const text = await readConfigFile(picked[0]);
      if (text === undefined) {
        vscode.window.showErrorMessage('Could not read the selected file.');
        return;
      }
      sources.push(toSource(picked[0], text));
    }
    if (sources.length) {
      await reviewProfiles(context, databaseTreeProvider, sources);
    }
  } catch (err: unknown) {
    if (err instanceof ConfigFileError) {
      vscode.window.showErrorMessage(err.message);
      return;
    }
    await ErrorHandlers.handleCommandError(err, 'import connections from .nexql/config.toml');
  }
}
