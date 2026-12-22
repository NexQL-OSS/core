import type * as vscode from 'vscode';

/**
 * Ids of the connections the user shares with agents. Kept in extension state,
 * not in settings, so a workspace cannot turn sharing on.
 */
const SHARED_CONNECTIONS_KEY = 'postgres-explorer.mcp.sharedConnections';

/** Undefined when nothing is shared. */
export function getSharedConnectionIds(state: vscode.Memento): string[] | undefined {
  const ids = state.get<unknown>(SHARED_CONNECTIONS_KEY);
  return Array.isArray(ids) && ids.length > 0 ? ids.map(String) : undefined;
}

export async function setSharedConnectionIds(state: vscode.Memento, ids: readonly string[]): Promise<void> {
  await state.update(SHARED_CONNECTIONS_KEY, ids.length > 0 ? [...ids] : undefined);
}
