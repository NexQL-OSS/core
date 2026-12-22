/**
 * Offers to import `.nexql/config.toml` connections when a trusted workspace
 * has new or changed ones. Never connects and never writes without a review.
 */
import * as vscode from 'vscode';
import { planSources, readWorkspaceSources, reviewProfiles } from '../../commands/nexqlConfigCommands';
import type { DatabaseTreeProvider } from '../../providers/DatabaseTreeProvider';
import { NEXQL_CONFIG_RELATIVE_PATH } from './nexqlConfig';

const NEVER_KEY = 'nexql.workspaceProfiles.never';
const REVIEW = 'Review';
const NOT_NOW = 'Not now';
const NEVER = 'Never for this workspace';

export class WorkspaceProfileDetector implements vscode.Disposable {
  /** File contents already offered in this window, by file. */
  private readonly offered = new Map<string, string>();
  private readonly disposables: vscode.Disposable[] = [];
  private watchers: vscode.Disposable[] = [];
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly tree: DatabaseTreeProvider,
    private readonly log: (message: string) => void,
  ) {}

  start(): void {
    this.disposables.push(
      vscode.workspace.onDidGrantWorkspaceTrust(() => this.run()),
      vscode.workspace.onDidChangeWorkspaceFolders(() => {
        this.watch();
        this.run();
      }),
    );
    this.watch();
    this.run();
  }

  private watch(): void {
    this.watchers.forEach((w) => w.dispose());
    this.watchers = (vscode.workspace.workspaceFolders ?? []).map((folder) => {
      const watcher = vscode.workspace.createFileSystemWatcher(
        new vscode.RelativePattern(folder, NEXQL_CONFIG_RELATIVE_PATH),
      );
      watcher.onDidCreate(() => this.run());
      watcher.onDidChange(() => this.run());
      return watcher;
    });
  }

  private run(): void {
    this.check().catch((error) => this.log(`[workspace profiles] ${error}`));
  }

  /** Offer files again that were already offered in this window. */
  forget(): void {
    this.offered.clear();
  }

  /** Resolves once any notification shown has been answered. */
  async check(): Promise<void> {
    // One scan at a time; the wait for the user's answer is outside the queue.
    const scan = this.queue.then(() => this.scan());
    this.queue = scan.catch(() => undefined);
    const message = await scan;
    if (!message) {
      return;
    }
    const answer = await vscode.window.showInformationMessage(message, REVIEW, NOT_NOW, NEVER);
    if (answer === NEVER) {
      await this.context.workspaceState.update(NEVER_KEY, true);
    } else if (answer === REVIEW && vscode.workspace.isTrusted) {
      // Read again: the file may have changed while the notification was up.
      await reviewProfiles(this.context, this.tree, await readWorkspaceSources(this.log));
    }
  }

  private async scan(): Promise<string | undefined> {
    if (!vscode.workspace.isTrusted || this.context.workspaceState.get<boolean>(NEVER_KEY)) {
      return undefined;
    }
    const sources = await readWorkspaceSources((m) => this.log(`[workspace profiles] ${m}`));
    const items = await planSources(this.context, sources);
    const fresh = sources.filter(
      (s) => this.offered.get(s.file) !== s.hash && items.some((i) => i.file === s.file && i.kind !== 'saved'),
    );
    if (!fresh.length) {
      return undefined;
    }
    fresh.forEach((s) => this.offered.set(s.file, s.hash));
    const pending = items.filter((i) => fresh.some((s) => s.file === i.file));
    const updates = pending.filter((i) => i.kind === 'update').length;
    if (updates) {
      return `The workspace connection file changed: ${updates} saved connection(s) can be updated.`;
    }
    return `This workspace has ${pending.length} connection${pending.length === 1 ? '' : 's'}.`;
  }

  dispose(): void {
    [...this.watchers, ...this.disposables].forEach((d) => d.dispose());
  }
}

let detector: WorkspaceProfileDetector | undefined;

export function startWorkspaceProfileDetection(
  context: vscode.ExtensionContext,
  tree: DatabaseTreeProvider,
  log: (message: string) => void,
): void {
  detector = new WorkspaceProfileDetector(context, tree, log);
  context.subscriptions.push(detector);
  detector.start();
}

/** Undo "Never for this workspace" and look again. */
export async function askAboutWorkspaceProfilesAgain(context: vscode.ExtensionContext): Promise<void> {
  await context.workspaceState.update(NEVER_KEY, undefined);
  vscode.window.showInformationMessage('NexQL will offer this workspace\'s connections again when there is something to add or update.');
  detector?.forget();
  await detector?.check();
}
