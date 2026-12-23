import * as crypto from 'crypto';
import * as path from 'path';
import * as vscode from 'vscode';
import type { ChangedHostKey, HostKeyDetails, SshPrompts } from './sshConnect';
import { isSshBackground } from './sshContext';

/** After "Cancel", background work (tree refresh, dashboards) must not ask again at once. */
export const DECLINE_MEMORY_MS = 30_000;

export const FORGET_HOST_KEY_COMMAND = 'postgres-explorer.ssh.forgetHostKey';

/** Runs one question per subject at a time and remembers a refusal for a short while. */
class QuestionGate<T> {
  private readonly open = new Map<string, Promise<T | undefined>>();
  private readonly declined = new Map<string, number>();

  /** The user asks again on purpose. */
  clearDecline(subject: string): void {
    this.declined.delete(subject);
  }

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

  /** Notices from background work, shown once each. */
  const noticed = new Set<string>();
  const firstTime = (subject: string): boolean => !noticed.has(subject) && !!noticed.add(subject);
  const subjectOf = (d: HostKeyDetails): string => `${d.host}:${d.port} ${d.fingerprint}`;

  const confirmUnknownHostKey = async (details: HostKeyDetails): Promise<boolean> => {
    const at = `${details.host}:${details.port}`;
    const answer = await hostKeys.ask(subjectOf(details), async () => {
      const cancel: vscode.MessageItem = { title: 'Cancel', isCloseAffordance: true };
      const accept: vscode.MessageItem = { title: 'Trust Key and Connect' };
      // Cancel comes first because VS Code makes the first button the default one.
      const choice = await vscode.window.showWarningMessage(
        `Trust the SSH host ${at}?`,
        {
          modal: true,
          detail:
            `NexQL has not connected to this host before. Compare the fingerprint with the one from your ` +
            `administrator.\n\nKey type: ${details.keyType}\nFingerprint: ${details.fingerprint}`,
        },
        cancel,
        accept,
      );
      return choice === accept ? true : undefined;
    });
    return answer === true;
  };

  return {
    confirmUnknownHostKey,

    offerUnknownHostKey(details: HostKeyDetails, accept: () => void): void {
      const at = `${details.host}:${details.port}`;
      if (!firstTime(at)) {
        return;
      }
      const review = 'Review Key';
      void vscode.window
        .showInformationMessage(
          `The SSH host ${at} is not known yet. Connect to it once from the NexQL explorer, or review its key now.`,
          review,
        )
        .then(async (choice) => {
          if (choice !== review) {
            return;
          }
          hostKeys.clearDecline(subjectOf(details));
          if (await confirmUnknownHostKey(details)) {
            accept();
          }
        });
    },

    reportChangedHostKey(details: ChangedHostKey): void {
      if (isSshBackground() && !firstTime(`changed ${details.host}:${details.port}`)) {
        return;
      }
      const forget = 'Forget Old Key...';
      void vscode.window
        .showErrorMessage(details.message, ...(details.ownEntry ? [forget] : []))
        .then((choice) => {
          if (choice === forget) {
            void vscode.commands.executeCommand(FORGET_HOST_KEY_COMMAND, details.host, details.port);
          }
        });
    },

    reportPassphraseNeeded(keyPath: string): void {
      if (firstTime(`passphrase ${keyPath}`)) {
        void vscode.window.showInformationMessage(
          `The SSH key ${keyPath} needs a passphrase. Connect once from the NexQL explorer to enter it.`,
        );
      }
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
