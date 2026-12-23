import * as vscode from 'vscode';
import { SSHService } from '../services/SSHService';
import { knownHostName } from '../services/ssh/knownHosts';

/**
 * Removes a host from NexQL's own list of SSH host keys, so that the next
 * connection asks about it again. With `host`, only that host is offered.
 */
export async function cmdForgetSshHostKey(host?: string, port = 22): Promise<void> {
  const store = SSHService.getInstance().knownHosts;
  const only = typeof host === 'string' ? knownHostName(host, port) : undefined;
  try {
    const hosts = store.ownHosts().filter((h) => !only || h.name === only);
    if (hosts.length === 0) {
      void vscode.window.showInformationMessage(
        `NexQL has no stored SSH host key${only ? ` for ${only}` : ''}. ` +
          'Keys in your known_hosts file are removed with ssh-keygen -R.',
      );
      return;
    }
    const picked = await vscode.window.showQuickPick(
      hosts.map((h) => ({ label: h.name, detail: h.keys.join(', ') })),
      { title: 'Forget SSH Host Key', placeHolder: 'The next connection to this host asks about its key again' },
    );
    if (picked) {
      store.forget(picked.label);
      void vscode.window.showInformationMessage(`NexQL forgot the SSH host key of ${picked.label}.`);
    }
  } catch (err) {
    void vscode.window.showErrorMessage(`The SSH host key could not be removed: ${err instanceof Error ? err.message : err}`);
  }
}
