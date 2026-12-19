import { get as httpsGet } from 'https';
import type { ClientRequest } from 'http';
import * as vscode from 'vscode';
import { debugLog, debugWarn } from '../common/logger';
import {
  DAY_MS,
  isNewerVersion,
  isPrerelease,
  parseLatestRelease,
  shouldCheck,
} from '../services/releaseCheck';

export const RELEASE_API_URL = 'https://api.github.com/repos/NexQL-OSS/core/releases/latest';
export const RELEASE_CHECK_INTERVAL_MS = DAY_MS;
export const RELEASE_REQUEST_TIMEOUT_MS = 8000;
export const MAX_RELEASE_RESPONSE_BYTES = 1024 * 1024;

export const CHECK_FOR_NEW_RELEASE_SETTING = 'postgresExplorer.updates.checkForNewRelease';
export const STATE_LAST_CHECK_AT = 'postgres-explorer.lastReleaseCheckAt';
export const STATE_LAST_ETAG = 'postgres-explorer.lastReleaseEtag';
export const STATE_LAST_NOTIFIED = 'postgres-explorer.lastNotifiedVersion';

export interface ReleaseResponse {
  status: number;
  etag?: string;
  body: string;
}

export type Requester = (etag: string | undefined) => Promise<ReleaseResponse>;

/** GET the latest release with Node https: two headers, optional ETag, 8 s timeout, 1 MB body cap. */
export function requestLatestRelease(
  etag: string | undefined,
  get: typeof httpsGet = httpsGet,
): Promise<ReleaseResponse> {
  return new Promise((resolve, reject) => {
    let settled = false;
    let timer: NodeJS.Timeout | undefined;
    let req: ClientRequest | undefined;

    const finish = (cb: () => void): void => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      cb();
    };

    const headers: Record<string, string> = {
      'User-Agent': 'nexql-vscode',
      Accept: 'application/vnd.github+json',
    };
    if (etag) {
      headers['If-None-Match'] = etag;
    }

    try {
      req = get(RELEASE_API_URL, { headers }, (res) => {
        const status = res.statusCode ?? 0;
        if (status === 304) {
          res.resume();
          finish(() => resolve({ status, etag, body: '' }));
          return;
        }
        const chunks: Buffer[] = [];
        let size = 0;
        res.on('data', (chunk: Buffer | string) => {
          if (settled) {
            return;
          }
          const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          size += buf.length;
          if (size > MAX_RELEASE_RESPONSE_BYTES) {
            finish(() => reject(new Error('release response body exceeds 1 MB')));
            res.destroy?.();
            req?.destroy?.();
            return;
          }
          chunks.push(buf);
        });
        res.on('end', () => {
          const etagHeader = res.headers?.etag;
          finish(() =>
            resolve({
              status,
              etag: typeof etagHeader === 'string' ? etagHeader : undefined,
              body: Buffer.concat(chunks).toString('utf8'),
            }),
          );
        });
        res.on('error', (err: Error) => finish(() => reject(err)));
      });
    } catch (err) {
      finish(() => reject(err));
      return;
    }

    if (settled) {
      return;
    }
    req.on('error', (err: Error) => finish(() => reject(err)));
    timer = setTimeout(() => {
      finish(() => reject(new Error('release request timed out')));
      req?.destroy?.();
    }, RELEASE_REQUEST_TIMEOUT_MS);
    timer.unref();
  });
}

export class UpdateNotifier {
  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly requestRelease: Requester = (etag) => requestLatestRelease(etag),
  ) {}

  async checkAndNotify(opts: { force?: boolean } = {}): Promise<void> {
    const force = opts.force === true;
    try {
      if (!this.shouldRun()) {
        return;
      }
      const now = Date.now();
      const lastCheckAt = this.context.globalState.get<number>(STATE_LAST_CHECK_AT);
      if (!force && !shouldCheck(now, lastCheckAt, RELEASE_CHECK_INTERVAL_MS)) {
        return;
      }
      const current = this.currentVersion();
      if (!current) {
        return;
      }
      // A forced check always asks for a full response so "up to date" is accurate.
      const etag = force ? undefined : this.context.globalState.get<string>(STATE_LAST_ETAG);
      await this.context.globalState.update(STATE_LAST_CHECK_AT, now);
      const response = await this.requestRelease(etag);
      if (typeof response.etag === 'string' && response.etag) {
        await this.context.globalState.update(STATE_LAST_ETAG, response.etag);
      }
      if (response.status === 304) {
        debugLog('[releaseCheck] not modified');
        if (force) {
          await this.showUpToDate(current);
        }
        return;
      }
      if (response.status !== 200) {
        debugWarn(`[releaseCheck] unexpected release response status ${response.status}`);
        if (force) {
          await this.showCheckFailed();
        }
        return;
      }
      let json: unknown;
      try {
        json = JSON.parse(response.body);
      } catch (err) {
        debugWarn('[releaseCheck] invalid release JSON', err);
        if (force) {
          await this.showCheckFailed();
        }
        return;
      }
      const latest = parseLatestRelease(json);
      if (!latest) {
        debugWarn('[releaseCheck] unexpected release payload');
        if (force) {
          await this.showCheckFailed();
        }
        return;
      }
      if (!isNewerVersion(current, latest.version)) {
        debugLog(`[releaseCheck] up to date: installed ${current}, latest ${latest.version}`);
        if (force) {
          await this.showUpToDate(current);
        }
        return;
      }
      const lastNotified = this.context.globalState.get<string>(STATE_LAST_NOTIFIED);
      if (!force && lastNotified === latest.version) {
        return;
      }
      await this.context.globalState.update(STATE_LAST_NOTIFIED, latest.version);
      await this.notifyAvailable(current, latest.version, latest.url);
    } catch (err) {
      debugWarn('[releaseCheck] check failed', err);
      if (force) {
        try {
          await this.showCheckFailed();
        } catch {
          // never surface errors beyond the quiet failure line
        }
      }
    }
  }

  private shouldRun(): boolean {
    const checkEnabled = vscode.workspace
      .getConfiguration()
      .get<boolean>(CHECK_FOR_NEW_RELEASE_SETTING, true);
    if (!checkEnabled) {
      return false;
    }
    const autoCheckUpdates = vscode.workspace
      .getConfiguration('extensions')
      .get<boolean>('autoCheckUpdates', true);
    if (!autoCheckUpdates) {
      return false;
    }
    if (this.context.extensionMode !== vscode.ExtensionMode.Production) {
      return false;
    }
    if (isPrerelease(this.currentVersion())) {
      return false;
    }
    if (vscode.env.uiKind === vscode.UIKind.Web) {
      return false;
    }
    return true;
  }

  private currentVersion(): string {
    return String(this.context.extension.packageJSON.version ?? '');
  }

  private async notifyAvailable(current: string, latest: string, url: string): Promise<void> {
    const choice = await vscode.window.showInformationMessage(
      `NexQL ${latest} is available (you have ${current}).`,
      "What's New",
      'View in Extensions',
      "Don't check again",
    );
    if (choice === "What's New") {
      await vscode.env.openExternal(vscode.Uri.parse(url));
    } else if (choice === 'View in Extensions') {
      await vscode.commands.executeCommand('extension.open', this.context.extension.id);
    } else if (choice === "Don't check again") {
      await vscode.workspace
        .getConfiguration()
        .update(CHECK_FOR_NEW_RELEASE_SETTING, false, vscode.ConfigurationTarget.Global);
      await vscode.window.showInformationMessage(
        'NexQL will not check for new releases. Re-enable it with the postgresExplorer.updates.checkForNewRelease setting.',
      );
    }
  }

  private async showUpToDate(current: string): Promise<void> {
    await vscode.window.showInformationMessage(`NexQL is up to date (${current}).`);
  }

  private async showCheckFailed(): Promise<void> {
    await vscode.window.showInformationMessage('NexQL: could not check for a new release.');
  }
}
