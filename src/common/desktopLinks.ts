import * as vscode from 'vscode';

/** Website download page (direct links to every installer). */
export const DESKTOP_DOWNLOAD_URL = 'https://nexql.astrx.dev/desktop/download';
/** Latest GitHub release for NexQL Desktop. */
export const DESKTOP_RELEASES_URL = 'https://github.com/NexQL-OSS/desktop/releases/latest';
/** One-line copy shared by the What's New and Explorer banners. */
export const DESKTOP_BANNER_COPY = 'NexQL Desktop is out: the same workbench and NexQL Bot as a standalone app for Linux, macOS and Windows. No VS Code needed.';
/** Global-state key set when the user dismisses the Explorer banner. */
export const DESKTOP_BANNER_DISMISSED_KEY = 'postgres-explorer.desktopBannerDismissed';

export const OPEN_DESKTOP_DOWNLOAD_COMMAND = 'postgres-explorer.openDesktopDownload';
export const DISMISS_DESKTOP_BANNER_COMMAND = 'postgres-explorer.dismissDesktopBanner';

/** Hide the Explorer banner once dismissed, and always in web (vscode.dev) hosts. */
export function shouldShowDesktopBanner(dismissed: boolean, uiKind: vscode.UIKind | undefined): boolean {
  return !dismissed && uiKind !== vscode.UIKind.Web;
}

/** Tree view banner message; only the two banner commands are trusted. */
export function buildDesktopBannerMarkdown(): vscode.MarkdownString {
  const markdown = new vscode.MarkdownString(
    `${DESKTOP_BANNER_COPY} [Download](command:${OPEN_DESKTOP_DOWNLOAD_COMMAND}) | [Dismiss](command:${DISMISS_DESKTOP_BANNER_COMMAND})`
  );
  markdown.isTrusted = { enabledCommands: [OPEN_DESKTOP_DOWNLOAD_COMMAND, DISMISS_DESKTOP_BANNER_COMMAND] };
  markdown.supportThemeIcons = true;
  return markdown;
}

/**
 * @types/vscode 1.105 types TreeView.message as string only, but VS Code renders
 * a MarkdownString there (including trusted command links).
 */
export function setTreeViewMessage(
  treeView: vscode.TreeView<unknown>,
  message: vscode.MarkdownString | undefined
): void {
  const view = treeView as unknown as { message?: string | vscode.MarkdownString };
  view.message = message;
}
