import * as vscode from 'vscode';
import { ConnectionUtils } from '../../utils/connectionUtils';
import { NEXQL_CONFIG_RELATIVE_PATH, parseNexqlConfig } from '../connections/nexqlConfig';
import { getLinks, loadProfiles, plain, readConfigFile } from '../connections/workspaceProfiles';

/**
 * The default profile of the folder's `.nexql/config.toml`, as a saved connection. Only read, and only
 * offered: a file from a repository never connects anything by itself, and a profile that was not
 * imported is not offered.
 */
export async function workspaceDefaultConnection(
  context: vscode.ExtensionContext,
  file: vscode.Uri,
): Promise<{ connectionId: string; database: string; reason: string } | undefined> {
  const folder = vscode.workspace.getWorkspaceFolder(file);
  if (!folder || !vscode.workspace.isTrusted) {
    return undefined;
  }
  const uri = vscode.Uri.joinPath(folder.uri, NEXQL_CONFIG_RELATIVE_PATH);
  try {
    const text = await readConfigFile(uri, folder.uri);
    const name = text === undefined ? undefined : parseNexqlConfig(text).topLevel.default_profile;
    if (text === undefined || typeof name !== 'string') {
      return undefined;
    }
    const link = getLinks(context).find((l) => l.file === uri.toString() && l.profile === name);
    const profile = loadProfiles(text).profiles.find((p) => p.name === name);
    const connection = link && ConnectionUtils.findConnection(link.connectionId);
    const database = profile?.connection.database || connection?.database;
    return connection && database
      ? { connectionId: String(connection.id), database, reason: `default profile “${plain(name, 60)}” of this folder` }
      : undefined;
  } catch {
    return undefined;
  }
}
