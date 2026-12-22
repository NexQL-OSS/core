import * as crypto from 'crypto';
import * as path from 'path';
import * as vscode from 'vscode';
import type { ChangedHostKey, SshPrompts } from './sshConnect';

/** After "Cancel", background work (tree refresh, dashboards) must not ask again at once. */
export const DECLINE_MEMORY_MS = 30_000;

/** Runs one question per subject at a time and remembers a refusal for a short while. */
class QuestionGate<T> {
  private readonly open = new Map<string, Promise<T | undefined>>();
  private readonly declined = new Map<string, number>();

  ask(subject: string, question: () => Promise<T | undefined>): Promise<T | undefined> {
    const running = this.open.get(subject);
    if (running) {
      return running;
    }
    if (Date.now() - (this.declined.get(subject) ?? -Infinity) < DECLINE_MEMORY_MS) {
      return Promise.resolve(undefined);
    }
    const asked = question()
      .then((answer) => {
        if (answer === undefined) {
          this.declined.set(subject, Date.now());
        } else {
          this.declined.delete(subject);
        }
        return answer;
      })
      .finally(() => this.open.delete(subject));
    this.open.set(subject, asked);
    return asked;
  }
}

/** Keyed by the key file, so one key used by several connections is asked for once. */
function passphraseSecretKey(keyPath: string): string {
  return `postgres-ssh-passphrase-${crypto.createHash('sha256').update(path.resolve(keyPath)).digest('hex')}`;
}

export function createSshPrompts(secrets: vscode.SecretStorage): SshPrompts {
  const hostKeys = new QuestionGate<true>();
  const passphrases = new QuestionGate<string>();

  return {
    async confirmChangedHostKey(details: ChangedHostKey): Promise<boolean> {
      const at = `${details.host}:${details.port}`;
      const answer = await hostKeys.ask(`${at} ${details.fingerprint}`, async () => {
        const cancel: vscode.MessageItem = { title: 'Cancel', isCloseAffordance: true };
        const accept: vscode.MessageItem = { title: 'Accept New Key and Connect' };
        // Cancel comes first because VS Code makes the first button the default one.
        const choice = await vscode.window.showWarningMessage(
          `The SSH host key of ${at} has changed.`,
          {
            modal: true,
            detail:
              `This happens when the server was reinstalled, but also when someone intercepts the connection. ` +
              `Accept the new key only if you know why it changed, and compare it with the one from your administrator.\n\n` +
              `Known: ${details.knownFingerprints.join('\n')}\n` +
              `New: ${details.fingerprint} (${details.keyType})`,
          },
          cancel,
          accept,
        );
        return choice === accept ? true : undefined;
      });
      return answer === true;
    },

    askPassphrase(keyPath: string, retry: boolean): Promise<string | undefined> {
      return passphrases.ask(keyPath, async () =>
        vscode.window.showInputBox({
          title: 'SSH key passphrase',
          prompt: retry
            ? `That passphrase is not correct. Enter the passphrase for ${keyPath}`
            : `Enter the passphrase for ${keyPath}. It is kept in VS Code's secret storage on this computer.`,
          password: true,
          ignoreFocusOut: true,
        }),
      );
    },

    getSavedPassphrase: async (keyPath) => secrets.get(passphraseSecretKey(keyPath)),
    savePassphrase: async (keyPath, passphrase) => secrets.store(passphraseSecretKey(keyPath), passphrase),
    forgetPassphrase: async (keyPath) => secrets.delete(passphraseSecretKey(keyPath)),
  };
}
