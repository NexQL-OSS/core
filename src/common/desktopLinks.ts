import * as vscode from 'vscode';

/** Website download page (direct links to every installer). */
export const DESKTOP_DOWNLOAD_URL = 'https://nexql.astrx.dev/desktop/download';
/** Latest GitHub release for NexQL Desktop. */
export const DESKTOP_RELEASES_URL = 'https://github.com/NexQL-OSS/desktop/releases/latest';
/** Host of the NexQL website; only links there get UTM tags (GitHub ignores them). */
const WEBSITE_HOST = 'nexql.astrx.dev';

/**
 * Tags a link to the NexQL website with UTM parameters, so the site's analytics can tell
 * which place in the extension sent the visitor. `placement` names that place
 * (for example `explorer_banner`). Links to other hosts are returned unchanged.
 */
export function withUtm(url: string, placement: string): string {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return url;
  }
  if (parsed.host !== WEBSITE_HOST) {
    return url;
  }
  parsed.searchParams.set('utm_source', 'vscode');
  parsed.searchParams.set('utm_medium', 'extension');
  parsed.searchParams.set('utm_campaign', 'in_product');
  parsed.searchParams.set('utm_content', placement);
  return parsed.toString();
}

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

/** Connections-tree row shown above the connections. A tree item, not TreeView.message: a MarkdownString there needs a proposed API and breaks activation. */
export const DESKTOP_BANNER_LABEL = 'Get NexQL Desktop';
export const DESKTOP_BANNER_DESCRIPTION = 'standalone app';
export const DESKTOP_BANNER_TREE_TYPE = 'desktop-banner';
/** Resource URI on the banner row; the decoration provider colours rows with this scheme. */
export const DESKTOP_BANNER_SCHEME = 'nexql-banner';
export const DESKTOP_BANNER_URI = `${DESKTOP_BANNER_SCHEME}:/desktop`;
