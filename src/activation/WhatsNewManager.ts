
import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs';
import { readSharedTemplateCss } from '../lib/template-loader';
import { DESKTOP_BANNER_COPY, DESKTOP_DOWNLOAD_URL, DESKTOP_RELEASES_URL, withUtm } from '../common/desktopLinks';

/** A website link tagged for the What's New page, escaped for an HTML attribute. */
function whatsNewHref(url: string, placement: string): string {
  return withUtm(url, placement).replace(/&/g, '&amp;');
}

/** Internal id for {@link vscode.window.createWebviewPanel} (not a sidebar view). */
const WHATS_NEW_PANEL_VIEW_TYPE = 'postgresExplorer.whatsNew';

export class WhatsNewManager {
  private static readonly globalStateKey = 'postgres-explorer.lastRunVersion';

  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly extensionUri: vscode.Uri
  ) { }

  public async checkAndShow(manual: boolean = false): Promise<void> {
    const currentVersion = this.context.extension.packageJSON.version;
    const lastRunVersion = this.context.globalState.get<string>(WhatsNewManager.globalStateKey);

    if (manual || currentVersion !== lastRunVersion) {
      await this.showWhatsNew(currentVersion);
      await this.context.globalState.update(WhatsNewManager.globalStateKey, currentVersion);
    }

    if (!manual && lastRunVersion === undefined) {
      await this.showWelcome(currentVersion);
    }
  }

  private async showWelcome(version: string): Promise<void> {
    const choice = await vscode.window.showInformationMessage(
      `Welcome to NexQL ${version}.`,
      'Quick start',
      "What's New"
    );
    if (choice === 'Quick start') {
      await vscode.commands.executeCommand(
        'workbench.action.openWalkthrough',
        `${this.context.extension.id}#nexqlWelcome`,
        false
      );
    } else if (choice === "What's New") {
      await this.checkAndShow(true);
    }
  }

  private async showWhatsNew(version: string): Promise<void> {
    const column = vscode.window.activeTextEditor
      ? vscode.ViewColumn.Beside
      : vscode.ViewColumn.One;

    const panel = vscode.window.createWebviewPanel(
      WHATS_NEW_PANEL_VIEW_TYPE,
      `What's New in NexQL ${version}`,
      column,
      {
        enableScripts: true,
        enableCommandUris: true,
        localResourceRoots: [
          vscode.Uri.joinPath(this.extensionUri, 'resources'),
          vscode.Uri.joinPath(this.extensionUri, 'out')
        ]
      }
    );

    panel.webview.html = await this.getWebviewContent(panel.webview, version);

    const messageSub = panel.webview.onDidReceiveMessage(async (message: { type?: string; command?: string; url?: string }) => {
      if (message?.type === 'openWalkthrough') {
        await vscode.commands.executeCommand(
          'workbench.action.openWalkthrough',
          `${this.context.extension.id}#nexqlWelcome`,
          false
        );
        return;
      }
      if (message?.type === 'openExternal' && typeof message.url === 'string') {
        try {
          await vscode.env.openExternal(vscode.Uri.parse(message.url));
        } catch (err) {
          console.warn('[NexQL WhatsNew] openExternal failed', err);
        }
        return;
      }
      if (message?.type !== 'runCommand' || typeof message.command !== 'string') {
        return;
      }
      const isAllowed =
        message.command.startsWith('postgres-explorer.') ||
        message.command === 'postgresExplorer.chatView.focus';
      if (!isAllowed) {
        return;
      }
      await vscode.commands.executeCommand(message.command);
    });
    panel.onDidDispose(() => messageSub.dispose());
  }

  private getCommunityLinks(): { issues: string; website: string; repository: string; discussions: string } {
    const pkg = this.context.extension.packageJSON as {
      bugs?: { url?: string };
      homepage?: string;
      repository?: { url?: string } | string;
    };
    const issues = pkg.bugs?.url ?? 'https://github.com/NexQL-OSS/core/issues';
    const website = pkg.homepage ?? 'https://nexql.astrx.dev/';
    let repoBase = 'https://github.com/NexQL-OSS/core';
    const repo = pkg.repository;
    if (typeof repo === 'object' && repo?.url) {
      repoBase = repo.url.replace(/\.git$/i, '');
    } else if (typeof repo === 'string') {
      repoBase = repo.replace(/\.git$/i, '');
    }
    return {
      issues,
      website,
      repository: repoBase,
      discussions: `${repoBase}/discussions`,
    };
  }

  private async getWebviewContent(webview: vscode.Webview, version: string): Promise<string> {
    const changelogContent = await this.getChangelogContent();
    const links = this.getCommunityLinks();
    const sharedCss = await readSharedTemplateCss(this.extensionUri);
    const logoPath = webview.asWebviewUri(vscode.Uri.joinPath(this.extensionUri, 'resources', 'postgres-explorer.png'));
    const markedUri = webview.asWebviewUri(vscode.Uri.joinPath(this.extensionUri, 'resources', 'marked.min.js'));
    const highlightScriptUri = webview.asWebviewUri(vscode.Uri.joinPath(this.extensionUri, 'resources', 'highlight.min.js'));
    const highlightCssUri = webview.asWebviewUri(vscode.Uri.joinPath(this.extensionUri, 'resources', 'highlight.css'));

    const encodedChangelog = Buffer.from(changelogContent).toString('base64');

    return `
      <!DOCTYPE html>
      <html lang="en">
      <head>
        <meta charset="UTF-8">
        <meta name="viewport" content="width=device-width, initial-scale=1.0">
        <title>What's New in NexQL</title>
        <link rel="stylesheet" href="${highlightCssUri}">
        <script src="${markedUri}"></script>
        <script src="${highlightScriptUri}"></script>
        <style>
          ${sharedCss}

          /* ── What's New: a brand screen (display + serif faces, ribbon wash, higher elevation allowed) ── */
          /* Editor font + system/emoji fonts so changelog Unicode and emoji render reliably (GFM is default in marked). */
          body {
            font-family: var(--vscode-font-family), system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif,
              "Segoe UI Emoji", "Segoe UI Symbol", "Apple Color Emoji", "Noto Color Emoji", emoji;
            margin: 0;
            padding: 24px 20px 56px;
            line-height: 1.6;
            color: var(--vscode-editor-foreground);
            background-color: var(--vscode-editor-background);
            font-size: 13px;
          }
          .page { max-width: 820px; margin: 0 auto; }

          .hero {
            position: relative;
            overflow: hidden;
            border: 1px solid var(--pg-ui-border);
            border-radius: var(--pg-radius-lg);
            background-color: var(--pg-ui-surface-raised);
            box-shadow: var(--pg-elevation-3);
            padding: 0 28px 26px;
          }
          .hero .pg-ribbon { border-radius: 0; margin: 0 -28px 22px; width: auto; }
          .hero-top {
            display: flex;
            align-items: center;
            gap: 12px;
            margin-bottom: 18px;
          }
          .logo { width: 36px; height: 36px; flex-shrink: 0; border-radius: 8px; }
          .hero-top .pg-pill { font-family: var(--pg-font-mono); letter-spacing: 0.04em; }
          .header-actions {
            display: flex;
            align-items: center;
            gap: 2px;
            margin-left: auto;
          }
          .hero h1 {
            margin: 0 0 10px;
            font-size: clamp(30px, 6vw, 44px);
            line-height: 1.08;
            font-weight: 600;
            color: var(--vscode-foreground);
            border: none;
            padding: 0;
          }
          .hero h1 .pg-serif {
            font-style: italic;
            font-size: 1.12em;
            color: var(--pg-brand-accent);
          }
          .hero-lede {
            margin: 0 0 18px;
            max-width: 52ch;
            font-size: 14px;
            color: var(--pg-text-muted);
          }
          .hero-actions { display: flex; flex-wrap: wrap; gap: 8px; }
          .hero-actions .pg-btn { text-decoration: none; cursor: pointer; }

          .desktop-banner {
            display: flex;
            align-items: center;
            flex-wrap: wrap;
            gap: 14px 20px;
            margin: 18px 0 0;
            padding: 16px 20px;
          }
          .desktop-banner__title {
            margin: 0 0 4px;
            font-size: 13px;
            font-weight: 600;
            color: var(--vscode-foreground);
          }
          .desktop-banner__copy {
            margin: 0;
            max-width: 58ch;
            font-size: 13px;
            color: var(--pg-text-muted);
          }
          .desktop-banner__actions {
            display: flex;
            align-items: center;
            flex-wrap: wrap;
            gap: 12px;
            margin-left: auto;
          }
          .desktop-banner__actions .pg-btn { text-decoration: none; cursor: pointer; }
          .desktop-banner__releases {
            color: var(--vscode-textLink-foreground);
            font-size: 12px;
            text-decoration: none;
          }
          .desktop-banner__releases:hover { text-decoration: underline; }
          .desktop-banner__releases:focus-visible {
            outline: 1px solid var(--vscode-focusBorder);
            outline-offset: 2px;
            border-radius: 2px;
          }
          body.vscode-high-contrast .desktop-banner,
          body.vscode-high-contrast-light .desktop-banner {
            border-color: var(--vscode-contrastBorder, currentColor);
          }

          .icon-btn {
            display: inline-flex;
            align-items: center;
            justify-content: center;
            width: 32px;
            height: 32px;
            border-radius: 6px;
            color: var(--vscode-icon-foreground, var(--vscode-foreground));
            background: transparent;
            border: none;
            cursor: pointer;
            text-decoration: none;
            opacity: 0.9;
          }
          .icon-btn:hover {
            background: var(--vscode-toolbar-hoverBackground, rgba(128, 128, 128, 0.2));
            opacity: 1;
          }
          .icon-btn:focus-visible, .pg-btn:focus-visible, .release > summary:focus-visible {
            outline: 1px solid var(--vscode-focusBorder);
            outline-offset: 1px;
          }
          .icon-btn svg {
            width: 18px;
            height: 18px;
            fill: none;
            stroke: currentColor;
            stroke-width: 1.75;
            stroke-linecap: round;
            stroke-linejoin: round;
          }
          .icon-btn svg.icon-filled {
            fill: currentColor;
            stroke: none;
          }

          /* ── Release notes: one block per version, one card per heading ── */
          .notes-label { margin: 34px 0 12px; }
          .release { margin: 0 0 14px; }
          .release > summary {
            list-style: none;
            display: flex;
            align-items: center;
            gap: 10px;
            padding: 8px 2px;
            cursor: pointer;
            font-family: var(--pg-font-display);
            font-size: 20px;
            font-weight: 600;
            letter-spacing: -0.01em;
            color: var(--vscode-foreground);
          }
          .release > summary::-webkit-details-marker { display: none; }
          .release > summary::before {
            content: '';
            width: 7px;
            height: 7px;
            border-right: 2px solid var(--pg-text-muted);
            border-bottom: 2px solid var(--pg-text-muted);
            transform: rotate(-45deg);
            transition: transform 0.15s ease;
            flex-shrink: 0;
          }
          .release[open] > summary::before { transform: rotate(45deg); }
          .release > summary .pg-pill { font-family: var(--pg-font-mono); font-size: 10.5px; }
          .release-body { display: grid; gap: 12px; padding-top: 6px; }
          .release:not([open]) > summary { font-size: 16px; font-weight: 500; color: var(--pg-text-muted); }

          .release-body .pg-card { margin: 0; box-shadow: var(--pg-elevation-1); }
          .release-body .pg-card-header { padding: 10px 16px; }
          .release-body .pg-card-title { font-size: 13px; }
          .release-body .pg-card-body { display: block; padding: 12px 16px; }
          .release-body .pg-card-body > :first-child { margin-top: 0; }
          .release-body .pg-card-body > :last-child { margin-bottom: 0; }

          /* ── Interactive Highlights grid & release filters ── */
          .highlights-wrap { display: grid; gap: 12px; margin: 4px 0 8px; }
          .highlights-grid {
            display: grid;
            grid-template-columns: repeat(2, minmax(0, 1fr));
            gap: 12px;
          }
          @media (max-width: 620px) {
            .highlights-grid { grid-template-columns: 1fr; }
          }
          .highlight-card {
            position: relative;
            overflow: hidden;
            appearance: none;
            width: 100%;
            min-height: 152px;
            text-align: left;
            font: inherit;
            color: var(--vscode-foreground);
            background: linear-gradient(
              180deg,
              color-mix(in srgb, var(--pg-brand-accent) 4%, var(--pg-ui-surface-raised, var(--vscode-editorWidget-background))) 0%,
              var(--pg-ui-surface-raised, var(--vscode-editorWidget-background)) 55%
            );
            border: 1px solid var(--pg-ui-border);
            border-radius: 10px;
            padding: 16px 16px 12px;
            cursor: pointer;
            box-shadow: var(--pg-elevation-1);
            transition: transform 0.18s ease, box-shadow 0.18s ease, border-color 0.18s ease, background-color 0.18s ease;
            display: flex;
            flex-direction: column;
            gap: 10px;
          }
          .highlight-card::before {
            content: '';
            position: absolute;
            top: 0;
            left: 0;
            right: 0;
            height: 2px;
            background: linear-gradient(90deg, var(--pg-brand-accent), color-mix(in srgb, var(--pg-brand-accent) 25%, transparent));
            opacity: 0.55;
            transition: opacity 0.18s ease;
          }
          .highlight-card:hover {
            transform: translateY(-2px);
            box-shadow: var(--pg-elevation-2, 0 8px 22px rgba(0, 0, 0, 0.14));
            border-color: color-mix(in srgb, var(--pg-brand-accent) 65%, var(--pg-ui-border));
          }
          .highlight-card:hover::before,
          .highlight-card[aria-expanded="true"]::before {
            opacity: 1;
          }
          .highlight-card:focus-visible {
            outline: 2px solid var(--vscode-focusBorder);
            outline-offset: 2px;
          }
          .highlight-card[aria-expanded="true"] {
            border-color: var(--pg-brand-accent);
            background: linear-gradient(
              180deg,
              color-mix(in srgb, var(--pg-brand-accent) 9%, var(--pg-ui-surface-raised, var(--vscode-editorWidget-background))) 0%,
              var(--pg-ui-surface-raised, var(--vscode-editorWidget-background)) 100%
            );
          }
          .highlight-card__head {
            display: flex;
            align-items: flex-start;
            gap: 11px;
          }
          .highlight-card__icon {
            width: 32px;
            height: 32px;
            border-radius: 8px;
            flex-shrink: 0;
            display: inline-flex;
            align-items: center;
            justify-content: center;
            background: color-mix(in srgb, var(--pg-brand-accent) 12%, transparent);
            color: var(--pg-brand-accent);
            border: 1px solid color-mix(in srgb, var(--pg-brand-accent) 22%, transparent);
          }
          .highlight-card__icon svg {
            width: 16px;
            height: 16px;
            fill: none;
            stroke: currentColor;
            stroke-width: 1.85;
            stroke-linecap: round;
            stroke-linejoin: round;
          }
          .highlight-card__title-wrap {
            flex: 1;
            min-width: 0;
            display: flex;
            flex-direction: column;
            gap: 2px;
          }
          .highlight-card__title {
            font-weight: 600;
            font-size: 13.5px;
            line-height: 1.32;
            color: var(--vscode-foreground);
            letter-spacing: -0.01em;
          }
          .highlight-card__meta {
            display: inline-flex;
            align-items: center;
            gap: 6px;
            flex-shrink: 0;
            margin-top: 2px;
          }
          .highlight-card__chevron {
            width: 6px;
            height: 6px;
            border-right: 1.75px solid var(--pg-text-muted);
            border-bottom: 1.75px solid var(--pg-text-muted);
            transform: rotate(45deg);
            transition: transform 0.16s ease;
            margin-top: -2px;
          }
          .highlight-card[aria-expanded="true"] .highlight-card__chevron {
            transform: rotate(-135deg);
            margin-top: 2px;
          }
          .highlight-card__desc {
            font-size: 12.5px;
            line-height: 1.52;
            color: var(--vscode-descriptionForeground);
            display: -webkit-box;
            -webkit-line-clamp: 2;
            -webkit-box-orient: vertical;
            overflow: hidden;
          }
          .highlight-card[aria-expanded="true"] .highlight-card__desc {
            display: block;
            overflow: visible;
          }
          .highlight-card__desc code {
            font-family: var(--vscode-editor-font-family);
            background: var(--vscode-textBlockQuote-background);
            padding: 1px 4px;
            border-radius: 3px;
            font-size: 0.92em;
          }
          .highlight-card__actions {
            margin-top: auto;
            padding-top: 10px;
            border-top: 1px solid color-mix(in srgb, var(--pg-ui-border) 55%, transparent);
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 8px;
          }
          .highlight-card__hint {
            font-family: var(--pg-font-mono);
            font-size: 10.5px;
            color: var(--pg-text-muted);
            white-space: nowrap;
          }
          .highlight-card[aria-expanded="true"] .highlight-card__hint {
            color: var(--pg-brand-accent);
          }
          .highlight-card__try {
            appearance: none;
            display: inline-flex;
            align-items: center;
            gap: 4px;
            font-family: var(--pg-font-mono);
            font-size: 11px;
            font-weight: 500;
            line-height: 1;
            padding: 5px 10px;
            border-radius: 999px;
            border: 1px solid color-mix(in srgb, var(--pg-brand-accent) 45%, var(--pg-ui-border));
            background: color-mix(in srgb, var(--pg-brand-accent) 10%, transparent);
            color: var(--vscode-foreground);
            cursor: pointer;
            white-space: nowrap;
            flex-shrink: 0;
            transition: background-color 0.14s ease, border-color 0.14s ease;
          }
          .highlight-card__try:hover {
            border-color: var(--pg-brand-accent);
            background: color-mix(in srgb, var(--pg-brand-accent) 22%, transparent);
          }
          .highlight-card__try:focus-visible {
            outline: 1px solid var(--vscode-focusBorder);
            outline-offset: 1px;
          }
          .highlight-card__tip {
            font-family: var(--pg-font-mono);
            font-size: 10.5px;
            color: var(--pg-text-muted);
            white-space: nowrap;
            overflow: hidden;
            text-overflow: ellipsis;
          }

          /* ── Release summary chips & filter pills ── */
          .release > summary {
            border-radius: 8px;
            padding: 8px 10px;
            margin: 0 -10px;
            transition: background-color 0.14s ease;
          }
          .release > summary:hover {
            background: color-mix(in srgb, var(--pg-brand-accent) 6%, transparent);
          }
          .release-summary-stats {
            margin-left: auto;
            display: inline-flex;
            align-items: center;
            gap: 6px;
            flex-wrap: wrap;
          }
          .release-stat-pill {
            font-family: var(--pg-font-mono);
            font-size: 10.5px;
            font-weight: 500;
            padding: 2px 8px;
            border-radius: 999px;
            border: 1px solid var(--pg-ui-border);
            color: var(--pg-text-muted);
            background: var(--pg-ui-surface-raised, transparent);
          }
          .release-filters {
            display: flex;
            flex-wrap: wrap;
            gap: 6px;
            align-items: center;
            margin: 6px 0 2px;
          }
          .release-filter {
            appearance: none;
            display: inline-flex;
            align-items: center;
            gap: 6px;
            font-family: var(--pg-font-mono);
            font-size: 11px;
            padding: 5px 11px;
            border-radius: 999px;
            border: 1px solid var(--pg-ui-border);
            background: var(--pg-ui-surface-raised, transparent);
            color: var(--pg-text-muted);
            cursor: pointer;
            transition: background-color 0.14s ease, color 0.14s ease, border-color 0.14s ease;
          }
          .release-filter:hover {
            color: var(--vscode-foreground);
            border-color: var(--pg-brand-accent);
          }
          .release-filter:focus-visible {
            outline: 1px solid var(--vscode-focusBorder);
            outline-offset: 1px;
          }
          .release-filter[aria-pressed="true"] {
            background: color-mix(in srgb, var(--pg-brand-accent) 14%, transparent);
            color: var(--vscode-foreground);
            border-color: var(--pg-brand-accent);
            font-weight: 600;
          }
          .cat-dot {
            width: 7px;
            height: 7px;
            border-radius: 50%;
            flex-shrink: 0;
            background: var(--pg-brand-accent);
          }
          .cat-dot--added { background: #10b981; }
          .cat-dot--changed { background: var(--pg-brand-accent); }
          .cat-dot--fixed { background: #f59e0b; }
          .cat-dot--other { background: #8b5cf6; }

          /* ── Upgraded release section cards & structured entry rows ── */
          .release-body .pg-card {
            border-radius: 10px;
            overflow: hidden;
          }
          .release-body .pg-card-header {
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 10px;
            padding: 11px 16px;
            background: color-mix(in srgb, var(--pg-brand-accent) 3%, var(--pg-ui-surface-raised, transparent));
          }
          .pg-card-title-wrap {
            display: inline-flex;
            align-items: center;
            gap: 8px;
          }
          .pg-card-count {
            font-family: var(--pg-font-mono);
            font-size: 10.5px;
            padding: 1px 7px;
            border-radius: 999px;
            border: 1px solid var(--pg-ui-border);
            color: var(--pg-text-muted);
          }
          .release-body .pg-card-body { padding: 4px 0; }
          .release-body .pg-card-body > p,
          .release-body .pg-card-body > blockquote {
            margin: 10px 16px;
          }
          .release-body .pg-card-body > ul.entry-list {
            list-style: none;
            padding: 0;
            margin: 0;
          }
          .release-body .pg-card-body > ul.entry-list > li {
            position: relative;
            margin: 0;
            padding: 11px 16px 11px 20px;
            border-bottom: 1px solid color-mix(in srgb, var(--pg-ui-border) 55%, transparent);
            line-height: 1.56;
            transition: background-color 0.14s ease;
          }
          .release-body .pg-card-body > ul.entry-list > li::before {
            content: '';
            position: absolute;
            left: 0;
            top: 8px;
            bottom: 8px;
            width: 2.5px;
            border-radius: 0 2px 2px 0;
            background: var(--pg-brand-accent);
            opacity: 0;
            transition: opacity 0.14s ease;
          }
          .release-body .pg-card-body > ul.entry-list > li:hover {
            background: color-mix(in srgb, var(--pg-brand-accent) 4%, transparent);
          }
          .release-body .pg-card-body > ul.entry-list > li:hover::before {
            opacity: 0.85;
          }
          .release-body .pg-card-body > ul.entry-list > li:last-child {
            border-bottom: none;
          }
          .entry-badge {
            display: inline-flex;
            align-items: center;
            vertical-align: middle;
            margin-left: 6px;
            font-family: var(--pg-font-mono);
            font-size: 10px;
            font-weight: 600;
            letter-spacing: 0.03em;
            padding: 1px 6px;
            border-radius: 999px;
            border: 1px solid color-mix(in srgb, var(--pg-brand-accent) 40%, var(--pg-ui-border));
            background: color-mix(in srgb, var(--pg-brand-accent) 10%, transparent);
            color: var(--pg-brand-accent);
          }
          .entry-badge--team {
            border-color: color-mix(in srgb, #8b5cf6 45%, var(--pg-ui-border));
            background: color-mix(in srgb, #8b5cf6 12%, transparent);
            color: #8b5cf6;
          }
          .release-body .pg-card.is-hidden,
          .release.is-hidden,
          .highlight-card.is-hidden,
          .release-body li.is-hidden { display: none; }

          /* ── Search & quick-launch toolbar ── */
          .notes-toolbar {
            display: flex;
            flex-wrap: wrap;
            align-items: center;
            justify-content: space-between;
            gap: 10px;
            margin: 30px 0 12px;
          }
          .notes-toolbar .notes-label { margin: 0; }
          .notes-controls {
            display: flex;
            flex-wrap: wrap;
            align-items: center;
            gap: 8px;
          }
          .search-wrap {
            position: relative;
            display: inline-flex;
            align-items: center;
          }
          .search-input {
            width: 240px;
            max-width: 100%;
            font: inherit;
            font-size: 12.5px;
            padding: 5px 28px 5px 10px;
            border-radius: 6px;
            border: 1px solid var(--pg-ui-border);
            background: var(--vscode-input-background, var(--vscode-editorWidget-background));
            color: var(--vscode-input-foreground, var(--vscode-foreground));
            outline: none;
          }
          .search-input::placeholder { color: var(--vscode-input-placeholderForeground, var(--pg-text-muted)); }
          .search-input:focus { border-color: var(--vscode-focusBorder); }
          .search-clear {
            position: absolute;
            right: 4px;
            appearance: none;
            border: 0;
            background: transparent;
            color: var(--pg-text-muted);
            cursor: pointer;
            font-size: 14px;
            line-height: 1;
            padding: 2px 5px;
            border-radius: 4px;
            display: none;
          }
          .search-clear.is-visible { display: inline-flex; }
          .search-clear:hover { color: var(--vscode-foreground); background: var(--vscode-toolbar-hoverBackground, rgba(128,128,128,0.2)); }
          .search-status {
            font-family: var(--pg-font-mono);
            font-size: 11px;
            color: var(--pg-text-muted);
            min-height: 16px;
          }
          .toolbar-btn {
            appearance: none;
            font-family: var(--pg-font-mono);
            font-size: 11px;
            padding: 5px 9px;
            border-radius: 6px;
            border: 1px solid var(--pg-ui-border);
            background: transparent;
            color: var(--pg-text-muted);
            cursor: pointer;
          }
          .toolbar-btn:hover { color: var(--vscode-foreground); border-color: var(--pg-brand-accent); }
          .toolbar-btn:focus-visible { outline: 1px solid var(--vscode-focusBorder); outline-offset: 1px; }
          .quick-actions {
            display: flex;
            flex-wrap: wrap;
            align-items: center;
            gap: 8px;
            margin: 12px 0 4px;
          }
          .quick-chip {
            appearance: none;
            display: inline-flex;
            align-items: center;
            gap: 5px;
            font-size: 12px;
            font-weight: 500;
            padding: 5px 11px;
            border-radius: 999px;
            border: 1px solid var(--pg-ui-border);
            background: var(--vscode-editorWidget-background, var(--vscode-textBlockQuote-background));
            color: var(--vscode-foreground);
            cursor: pointer;
            white-space: nowrap;
            transition: border-color 0.14s ease, background-color 0.14s ease;
          }
          .quick-chip:hover {
            border-color: var(--pg-brand-accent);
            background: color-mix(in srgb, var(--pg-brand-accent) 10%, transparent);
          }
          .quick-chip:focus-visible { outline: 1px solid var(--vscode-focusBorder); outline-offset: 1px; }
          .no-results {
            padding: 24px 16px;
            text-align: center;
            color: var(--pg-text-muted);
            font-size: 13px;
            border: 1px dashed var(--pg-ui-border);
            border-radius: 8px;
            display: none;
          }
          .no-results.is-visible { display: block; }
          @keyframes pgCardFlash {
            0% { box-shadow: 0 0 0 2px var(--pg-brand-accent); }
            100% { box-shadow: var(--pg-elevation-1); }
          }
          .release-body .pg-card.is-flash { animation: pgCardFlash 1.1s ease; }
          @media (prefers-reduced-motion: reduce) {
            .highlight-card, .highlight-card__chevron, .release-filter { transition: none; }
            .highlight-card:hover { transform: none; }
            .release-body .pg-card.is-flash { animation: none; }
          }
          body.vscode-high-contrast .highlight-card,
          body.vscode-high-contrast-light .highlight-card,
          body.vscode-high-contrast .release-filter,
          body.vscode-high-contrast-light .release-filter {
            border-color: var(--vscode-contrastBorder, currentColor);
          }

          .content a { color: var(--pg-brand-accent); text-decoration: none; }
          .content a:hover { text-decoration: underline; }
          .content code {
            font-family: var(--vscode-editor-font-family);
            background-color: var(--vscode-textBlockQuote-background);
            padding: 1px 4px;
            border-radius: 3px;
            font-size: 0.95em;
          }
          .content pre {
            background-color: var(--vscode-textBlockQuote-background);
            padding: 1rem;
            overflow-x: auto;
            border-radius: 4px;
          }
          .content pre code { background-color: transparent; padding: 0; }
          .content blockquote {
            border-left: 3px solid var(--pg-brand-accent);
            margin: 0 0 8px;
            padding: 2px 0 2px 12px;
            color: var(--vscode-descriptionForeground);
          }
          .content ul, .content ol { padding-left: 1.4rem; margin: 0; }
          .content li { margin-bottom: 0.5rem; }
          .content li:last-child { margin-bottom: 0; }
          .content p { margin: 0 0 8px; }
          .content li.task-list-item,
          .content li:has(> input[type="checkbox"]:first-child) {
            list-style-type: none;
            margin-left: -1.25rem;
          }
          .content input[type="checkbox"] {
            margin-right: 0.5rem;
            vertical-align: middle;
            pointer-events: none;
            accent-color: var(--pg-brand-accent);
          }
          .content hr { border: none; border-top: 1px solid var(--pg-ui-border); margin: 1.5rem 0; }
          .content table { border-collapse: collapse; width: 100%; margin: 1rem 0; font-size: 0.95em; }
          .content th, .content td { border: 1px solid var(--pg-ui-border); padding: 0.45rem 0.65rem; text-align: left; }
          .content thead th {
            background-color: var(--vscode-editor-lineHighlightBackground, var(--vscode-textBlockQuote-background));
            font-weight: 600;
          }
          .content img { max-width: 100%; height: auto; vertical-align: middle; }
          .content del { opacity: 0.9; }
          /* Theme-aware code blocks: base from VS Code; highlight.js classes keep token contrast. */
          .content pre code.hljs {
            background: transparent !important;
            color: var(--vscode-editor-foreground) !important;
          }
          .content pre:has(> code.hljs) {
            background-color: var(--vscode-textBlockQuote-background);
            border: 1px solid var(--pg-ui-border);
          }
          .content .hljs-comment,
          .content .hljs-quote { color: var(--vscode-descriptionForeground) !important; }
          .content .hljs-keyword,
          .content .hljs-selector-tag,
          .content .hljs-meta .hljs-keyword { color: var(--vscode-symbolIcon-keywordForeground, #569cd6) !important; }
          .content .hljs-string,
          .content .hljs-meta .hljs-string { color: var(--vscode-symbolIcon-stringForeground, #ce9178) !important; }
          .content .hljs-number,
          .content .hljs-literal { color: var(--vscode-symbolIcon-numberForeground, #b5cea8) !important; }
          .content .hljs-title,
          .content .hljs-section { color: var(--vscode-symbolIcon-methodForeground, #dcdcaa) !important; }
          .content .hljs-built_in,
          .content .hljs-type { color: var(--vscode-symbolIcon-classForeground, #4ec9b0) !important; }

          body.vscode-high-contrast .hero,
          body.vscode-high-contrast-light .hero { border-color: var(--vscode-contrastBorder, currentColor); }
          body.vscode-high-contrast .content a,
          body.vscode-high-contrast-light .content a { text-decoration: underline; }
        </style>
      </head>
      <body>
        <div class="page">
          <header class="hero pg-brand-wash">
            <span class="pg-ribbon" aria-hidden="true"></span>
            <div class="hero-top">
              <img src="${logoPath}" alt="" class="logo">
              <span class="pg-pill pg-pill--accent"><span class="pg-live-dot"></span>v${version}</span>
              <nav class="header-actions" aria-label="Community links">
                <a href="#" class="icon-btn" data-external-href="${whatsNewHref('https://nexql.astrx.dev/themes', 'whats_new_themes')}" title="NexQL Themes" aria-label="NexQL Themes">
                  <svg viewBox="0 0 24 24" aria-hidden="true">
                    <path d="M12 22C17.5228 22 22 17.5228 22 12C22 6.47715 17.5228 2 12 2C6.47715 2 2 6.47715 2 12C2 14.7255 3.09032 17.1962 4.85857 19C5.03442 19.1788 5.25367 19.317 5.4988 19.4045C5.74393 19.4921 6.00624 19.526 6.265 19.504C6.776 19.46 7.18 19.056 7.224 18.545C7.262 18.096 7.643 17.75 8.1 17.75H9.5C10.88 17.75 12 16.63 12 15.25V14.5C12 13.95 12.45 13.5 13 13.5H16.5C18.43 13.5 20 11.93 20 10C20 8.07 18.43 6.5 16.5 6.5H15.5C14.12 6.5 13 5.38 13 4V3C13 2.45 12.55 2 12 2"/>
                    <circle cx="7.5" cy="10.5" r="1.5" fill="currentColor"/>
                    <circle cx="11.5" cy="7.5" r="1.5" fill="currentColor"/>
                    <circle cx="16.5" cy="9.5" r="1.5" fill="currentColor"/>
                  </svg>
                </a>
                <a href="#" class="icon-btn" data-external-href="${whatsNewHref('https://nexql.astrx.dev/mcp', 'whats_new_mcp')}" title="NexQL MCP" aria-label="NexQL MCP">
                  <svg viewBox="0 0 24 24" class="icon-filled" aria-hidden="true" style="fill: currentColor; stroke: none;">
                    <path d="M15.688 2.343a2.588 2.588 0 00-3.61 0l-9.626 9.44a.863.863 0 01-1.203 0 .823.823 0 010-1.18l9.626-9.44a4.313 4.313 0 016.016 0 4.116 4.116 0 011.204 3.54 4.3 4.3 0 013.609 1.18l.05.05a4.115 4.115 0 010 5.9l-8.706 8.537a.274.274 0 000 .393l1.788 1.754a.823.823 0 010 1.18.863.863 0 01-1.203 0l-1.788-1.753a1.92 1.92 0 010-2.754l8.706-8.538a2.47 2.47 0 000-3.54l-.05-.049a2.588 2.588 0 00-3.607-.003l-7.172 7.034-.002.002-.098.097a.863.863 0 01-1.204 0 .823.823 0 010-1.18l7.273-7.133a2.47 2.47 0 00-.003-3.537z" />
                    <path d="M14.485 4.703a.823.823 0 000-1.18.863.863 0 00-1.204 0l-7.119 6.982a4.115 4.115 0 000 5.9 4.314 4.314 0 006.016 0l7.12-6.982a.823.823 0 000-1.18.863.863 0 00-1.204 0l-7.119 6.982a2.588 2.588 0 01-3.61 0 2.47 2.47 0 010-3.54l7.12-6.982z" />
                  </svg>
                </a>
                <a href="#" class="icon-btn" data-external-href="${links.issues}" title="GitHub Issues" aria-label="GitHub Issues">
                  <svg viewBox="0 0 24 24" aria-hidden="true">
                    <path d="M12 20v-9"/>
                    <path d="M8 20v-5"/>
                    <path d="M16 20v-5"/>
                    <path d="M12 4V3"/>
                    <path d="M8 4l-1 1"/>
                    <path d="M16 4l1 1"/>
                    <path d="M9 11H5"/>
                    <path d="M19 11h-4"/>
                    <ellipse cx="12" cy="11" rx="5" ry="6"/>
                  </svg>
                </a>
                <a href="#" class="icon-btn" data-external-href="${whatsNewHref(links.website, 'whats_new_website')}" title="Website" aria-label="Website">
                  <svg viewBox="0 0 24 24" aria-hidden="true">
                    <circle cx="12" cy="12" r="10"/>
                    <path d="M2 12h20"/>
                    <path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"/>
                  </svg>
                </a>
                <a href="#" class="icon-btn" data-external-href="${links.discussions}" title="GitHub Discussions" aria-label="GitHub Discussions">
                  <svg viewBox="0 0 24 24" aria-hidden="true">
                    <path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z"/>
                  </svg>
                </a>
              </nav>
            </div>
            <h1 class="pg-display">What's <span class="pg-serif">new</span> in NexQL</h1>
            <p class="hero-lede">Thanks for using NexQL. Here is what changed, newest first.</p>
            <div class="hero-actions">
              <button type="button" class="pg-btn pg-btn--primary" data-command="postgresExplorer.chatView.focus">Open NexQL Bot</button>
              <button type="button" class="pg-btn pg-btn--secondary" data-command="postgres-explorer.aiSettings">AI Providers</button>
              <button type="button" class="pg-btn pg-btn--secondary" data-walkthrough>Take the quick route</button>
            </div>
            <div class="quick-actions" aria-label="Quick feature shortcuts">
              <button type="button" class="quick-chip" data-command="postgres-explorer.settingsHub">Settings Hub →</button>
              <button type="button" class="quick-chip" data-command="postgres-explorer.audit.exportLog">Export Audit Log →</button>
              <button type="button" class="quick-chip" data-external-href="${whatsNewHref('https://nexql.astrx.dev/mcp', 'whats_new_mcp_chip')}">About nexql-mcp ↗</button>
            </div>
          </header>

          <section class="desktop-banner pg-card" aria-label="NexQL Desktop">
            <div>
              <p class="desktop-banner__title">NexQL Desktop</p>
              <p class="desktop-banner__copy">${DESKTOP_BANNER_COPY}</p>
            </div>
            <div class="desktop-banner__actions">
              <button type="button" class="pg-btn pg-btn--primary" data-external-href="${whatsNewHref(DESKTOP_DOWNLOAD_URL, 'whats_new_desktop')}" aria-label="Download NexQL Desktop">Download</button>
              <a href="#" class="desktop-banner__releases" data-external-href="${DESKTOP_RELEASES_URL}" aria-label="All NexQL Desktop releases">All releases</a>
            </div>
          </section>

          <div class="notes-toolbar">
            <p class="pg-mono-label notes-label">Release notes</p>
            <div class="notes-controls">
              <span id="search-status" class="search-status" aria-live="polite"></span>
              <div class="search-wrap">
                <input id="notes-search" class="search-input" type="search" placeholder="Search features, fixes… (/)" aria-label="Search release notes" />
                <button id="search-clear" class="search-clear" type="button" title="Clear search" aria-label="Clear search">×</button>
              </div>
              <button id="expand-all" class="toolbar-btn" type="button">Expand all</button>
              <button id="collapse-all" class="toolbar-btn" type="button">Collapse all</button>
            </div>
          </div>
          <div id="no-results" class="no-results">No release note entries matched your search.</div>
          <div id="markdown-content" class="content"></div>
        </div>

        <script>
          const vscode = acquireVsCodeApi();
          const rawContent = "${encodedChangelog}";
          /** atob() yields one char per byte; markdown is UTF-8 — must decode bytes to Unicode or em dashes etc. become mojibake (â). */
          function base64ToUtf8(b64) {
            const binary = atob(b64);
            const bytes = new Uint8Array(binary.length);
            for (let i = 0; i < binary.length; i++) {
              bytes[i] = binary.charCodeAt(i);
            }
            return new TextDecoder('utf-8').decode(bytes);
          }
          const decodedContent = base64ToUtf8(rawContent);
          const parseOpts = { async: false, breaks: true, gfm: true };
          const target = document.getElementById('markdown-content');

          /** Regroup the flat markdown: each "##" becomes a collapsible release, each "###" a card. */
          function buildReleases(html) {
            // DOMParser keeps the intro's badge image (dropped below) from being fetched.
            const src = new DOMParser().parseFromString(html, 'text/html').body;
            const out = document.createDocumentFragment();
            let release = null;
            let body = null;
            let cardBody = null;
            let currentSection = '';
            let openedFirst = false;

            function categoryDotClass(sectionName) {
              const s = (sectionName || '').toLowerCase();
              if (s.includes('add')) return 'cat-dot cat-dot--added';
              if (s.includes('fix')) return 'cat-dot cat-dot--fixed';
              if (s.includes('chang')) return 'cat-dot cat-dot--changed';
              return 'cat-dot cat-dot--other';
            }

            function highlightIconSvg(text) {
              if (/\\bnexql bot\\b|\\bchat\\b/.test(text)) {
                return '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3l1.9 4.6L18.5 9.5l-4.6 1.9L12 16l-1.9-4.6L5.5 9.5l4.6-1.9L12 3z"/><path d="M19 15l.9 2.1L22 18l-2.1.9L19 21l-.9-2.1L16 18l2.1-.9L19 15z"/></svg>';
              }
              if (/ai provider|cli agent|settings hub/.test(text)) {
                return '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="4" width="16" height="16" rx="2"/><rect x="9" y="9" width="6" height="6"/><path d="M9 1v3M15 1v3M9 20v3M15 20v3M20 9h3M20 14h3M1 9h3M1 14h3"/></svg>';
              }
              if (/health|dashboard/.test(text)) {
                return '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M22 12h-4l-3 9L9 3l-3 9H2"/></svg>';
              }
              if (/audit|safe|write|approval/.test(text)) {
                return '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><path d="M9 12l2 2 4-4"/></svg>';
              }
              return '<svg viewBox="0 0 24 24" aria-hidden="true"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>';
            }

            function buildHighlightsGrid(ul) {
              const wrap = document.createElement('div');
              wrap.className = 'highlights-wrap';
              const label = document.createElement('p');
              label.className = 'pg-mono-label';
              label.textContent = 'Highlights';
              label.style.margin = '2px 0 0';
              wrap.appendChild(label);

              const grid = document.createElement('div');
              grid.className = 'highlights-grid';
              Array.from(ul.querySelectorAll(':scope > li')).forEach(function (li) {
                const clone = li.cloneNode(true);
                const strong = clone.querySelector('strong');
                const titleText = strong ? (strong.textContent || '').trim() : '';
                if (strong) strong.remove();

                let descHtml = (clone.innerHTML || '').trim().replace(/^(?:&mdash;|&ndash;|—|–|-|:)\\s*/, '');
                let isPro = false;
                if (/\\s*\\(Pro\\)\\s*$/i.test(descHtml)) {
                  isPro = true;
                  descHtml = descHtml.replace(/\\s*\\(Pro\\)\\s*$/i, '').trim();
                }

                const card = document.createElement('button');
                card.type = 'button';
                card.className = 'highlight-card';
                card.setAttribute('aria-expanded', 'false');

                const desc = document.createElement('div');
                desc.className = 'highlight-card__desc';
                desc.innerHTML = descHtml;
                const lowerTitle = (titleText + ' ' + (desc.textContent || '')).toLowerCase();

                const head = document.createElement('div');
                head.className = 'highlight-card__head';

                const iconBox = document.createElement('span');
                iconBox.className = 'highlight-card__icon';
                iconBox.innerHTML = highlightIconSvg(lowerTitle);
                head.appendChild(iconBox);

                const titleWrap = document.createElement('div');
                titleWrap.className = 'highlight-card__title-wrap';
                const title = document.createElement('span');
                title.className = 'highlight-card__title';
                title.textContent = titleText || 'Update';
                titleWrap.appendChild(title);
                head.appendChild(titleWrap);

                const meta = document.createElement('span');
                meta.className = 'highlight-card__meta';
                if (isPro) {
                  const badge = document.createElement('span');
                  badge.className = 'pg-pill pg-pill--accent';
                  badge.textContent = 'Pro';
                  meta.appendChild(badge);
                }
                const chev = document.createElement('span');
                chev.className = 'highlight-card__chevron';
                chev.setAttribute('aria-hidden', 'true');
                meta.appendChild(chev);
                head.appendChild(meta);
                card.appendChild(head);
                card.appendChild(desc);

                const actions = document.createElement('div');
                actions.className = 'highlight-card__actions';
                const hint = document.createElement('span');
                hint.className = 'highlight-card__hint';
                hint.textContent = 'Read details';
                actions.appendChild(hint);

                let tryCmd = null;
                let tryLabel = null;
                let tipText = null;
                if (/\\bnexql bot\\b|\\bchat\\b/.test(lowerTitle)) {
                  tryCmd = 'postgresExplorer.chatView.focus';
                  tryLabel = 'Open Bot →';
                } else if (/ai provider|cli agent|settings hub/.test(lowerTitle)) {
                  tryCmd = 'postgres-explorer.aiSettings';
                  tryLabel = 'AI Settings →';
                } else if (/audit trail|audit log/.test(lowerTitle)) {
                  tryCmd = 'postgres-explorer.audit.exportLog';
                  tryLabel = 'Export Log →';
                } else if (/health|dashboard/.test(lowerTitle)) {
                  tipText = 'Right-click DB → Health';
                }

                if (tryCmd) {
                  const tryBtn = document.createElement('span');
                  tryBtn.role = 'button';
                  tryBtn.tabIndex = 0;
                  tryBtn.className = 'highlight-card__try';
                  tryBtn.textContent = tryLabel;
                  tryBtn.addEventListener('click', function (ev) {
                    ev.stopPropagation();
                    vscode.postMessage({ type: 'runCommand', command: tryCmd });
                  });
                  tryBtn.addEventListener('keydown', function (ev) {
                    if (ev.key === 'Enter' || ev.key === ' ') {
                      ev.preventDefault();
                      ev.stopPropagation();
                      vscode.postMessage({ type: 'runCommand', command: tryCmd });
                    }
                  });
                  actions.appendChild(tryBtn);
                } else if (tipText) {
                  const tip = document.createElement('span');
                  tip.className = 'highlight-card__tip';
                  tip.textContent = tipText;
                  actions.appendChild(tip);
                }
                card.appendChild(actions);

                card.addEventListener('click', function () {
                  const next = card.getAttribute('aria-expanded') !== 'true';
                  card.setAttribute('aria-expanded', String(next));
                  hint.textContent = next ? 'Collapse' : 'Read details';
                });

                grid.appendChild(card);
              });
              wrap.appendChild(grid);
              return wrap;
            }

            function upgradeEntryLists(card) {
              const items = Array.from(card.querySelectorAll('.pg-card-body > ul > li'));
              card.querySelectorAll('.pg-card-body > ul').forEach(function (ul) {
                ul.classList.add('entry-list');
              });
              items.forEach(function (li) {
                if (/\\(Pro\\)\\s*$/i.test(li.innerHTML)) {
                  li.innerHTML = li.innerHTML.replace(/\\s*\\(Pro\\)\\s*$/i, ' <span class="entry-badge">Pro</span>');
                } else if (/\\(Team\\)\\s*$/i.test(li.innerHTML)) {
                  li.innerHTML = li.innerHTML.replace(/\\s*\\(Team\\)\\s*$/i, ' <span class="entry-badge entry-badge--team">Team</span>');
                }
              });
              const countEl = card.querySelector('.pg-card-count');
              if (countEl && items.length > 0) {
                countEl.textContent = String(items.length);
              } else if (countEl) {
                countEl.remove();
              }
            }

            function enhanceRelease(rel, relBody) {
              const cards = Array.from(relBody.querySelectorAll(':scope > .pg-card[data-section]'));
              cards.forEach(upgradeEntryLists);
              if (cards.length > 0 && !openedFirst) {
                rel.open = true;
                openedFirst = true;
              }
              const filterable = cards.filter(function (c) {
                const name = (c.getAttribute('data-section') || '').toLowerCase();
                return name && name !== 'highlights';
              });
              const totalCount = filterable.reduce(function (sum, c) {
                return sum + c.querySelectorAll('li').length;
              }, 0);

              const sum = rel.querySelector(':scope > summary');
              if (sum && totalCount > 0) {
                const stats = document.createElement('span');
                stats.className = 'release-summary-stats';
                const statPill = document.createElement('span');
                statPill.className = 'release-stat-pill';
                statPill.textContent = totalCount + (totalCount === 1 ? ' update' : ' updates');
                stats.appendChild(statPill);
                sum.appendChild(stats);
              }

              if (filterable.length < 2) return;

              const bar = document.createElement('div');
              bar.className = 'release-filters';
              bar.setAttribute('role', 'group');
              bar.setAttribute('aria-label', 'Filter release notes');

              function setFilter(active) {
                bar.querySelectorAll('.release-filter').forEach(function (btn) {
                  btn.setAttribute('aria-pressed', String(btn.getAttribute('data-filter') === active));
                });
                filterable.forEach(function (c) {
                  const match = active === 'all' || c.getAttribute('data-section') === active;
                  c.classList.toggle('is-hidden', !match);
                });
              }

              const allBtn = document.createElement('button');
              allBtn.type = 'button';
              allBtn.className = 'release-filter';
              allBtn.setAttribute('data-filter', 'all');
              allBtn.setAttribute('aria-pressed', 'true');
              allBtn.textContent = 'All' + (totalCount ? ' (' + totalCount + ')' : '');
              allBtn.addEventListener('click', function () { setFilter('all'); });
              bar.appendChild(allBtn);

              filterable.forEach(function (c) {
                const name = c.getAttribute('data-section') || '';
                const count = c.querySelectorAll('li').length;
                const btn = document.createElement('button');
                btn.type = 'button';
                btn.className = 'release-filter';
                btn.setAttribute('data-filter', name);
                btn.setAttribute('aria-pressed', 'false');
                const dot = document.createElement('span');
                dot.className = categoryDotClass(name);
                dot.setAttribute('aria-hidden', 'true');
                btn.appendChild(dot);
                btn.appendChild(document.createTextNode(name + (count ? ' (' + count + ')' : '')));
                btn.addEventListener('click', function () { setFilter(name); });
                bar.appendChild(btn);
              });

              relBody.insertBefore(bar, filterable[0]);
            }

            function startCard(title) {
              const card = document.createElement('section');
              card.className = 'pg-card';
              if (title) {
                card.setAttribute('data-section', title);
                const head = document.createElement('div');
                head.className = 'pg-card-header';
                const titleWrap = document.createElement('span');
                titleWrap.className = 'pg-card-title-wrap';
                const dot = document.createElement('span');
                dot.className = categoryDotClass(title);
                dot.setAttribute('aria-hidden', 'true');
                titleWrap.appendChild(dot);
                const h = document.createElement('h3');
                h.className = 'pg-card-title';
                h.textContent = title;
                titleWrap.appendChild(h);
                head.appendChild(titleWrap);
                const count = document.createElement('span');
                count.className = 'pg-card-count';
                head.appendChild(count);
                card.appendChild(head);
              }
              cardBody = document.createElement('div');
              cardBody.className = 'pg-card-body';
              card.appendChild(cardBody);
              body.appendChild(card);
            }

            Array.from(src.childNodes).forEach(function (node) {
              const tag = node.nodeType === 1 ? node.tagName : '';
              if (tag === 'H2') {
                if (release && body) enhanceRelease(release, body);
                release = document.createElement('details');
                release.className = 'release';
                const sum = document.createElement('summary');
                const text = (node.textContent || '').trim();
                const m = text.match(/^\\[?([^\\]]*)\\]?\\s*(?:[-–—]\\s*(.*))?$/);
                const name = document.createElement('span');
                name.textContent = m && m[1] ? m[1] : text;
                sum.appendChild(name);
                if (m && m[2]) {
                  const date = document.createElement('span');
                  date.className = 'pg-pill';
                  date.textContent = m[2];
                  sum.appendChild(date);
                }
                release.appendChild(sum);
                body = document.createElement('div');
                body.className = 'release-body';
                release.appendChild(body);
                out.appendChild(release);
                cardBody = null;
                currentSection = '';
                return;
              }
              if (!release) return; // intro (badges, quick links) is replaced by the hero
              if (tag === 'H3') {
                const heading = (node.textContent || '').trim();
                currentSection = heading.toLowerCase();
                if (currentSection === 'highlights') {
                  cardBody = null;
                  return;
                }
                startCard(heading);
                return;
              }
              if (tag === 'HR') return;
              if (node.nodeType !== 1) return; // whitespace between blocks
              if (currentSection === 'highlights' && tag === 'UL') {
                body.appendChild(buildHighlightsGrid(node));
                return;
              }
              if (!cardBody) startCard('');
              cardBody.appendChild(document.importNode(node, true));
            });
            if (release && body) enhanceRelease(release, body);
            return out;
          }

          target.appendChild(buildReleases(marked.parse(decodedContent, parseOpts)));

          /* ── Wire live search, expand/collapse all, and quick-command buttons ── */
          document.querySelectorAll('[data-command]').forEach(function (btn) {
            btn.addEventListener('click', function () {
              const cmd = btn.getAttribute('data-command');
              if (cmd) vscode.postMessage({ type: 'runCommand', command: cmd });
            });
          });

          const searchInput = document.getElementById('notes-search');
          const searchClear = document.getElementById('search-clear');
          const searchStatus = document.getElementById('search-status');
          const noResults = document.getElementById('no-results');
          const allReleases = Array.from(document.querySelectorAll('#markdown-content > details.release'));
          const defaultOpenState = allReleases.map(function (r) { return r.open; });

          document.getElementById('expand-all')?.addEventListener('click', function () {
            allReleases.forEach(function (r) { r.open = true; });
          });
          document.getElementById('collapse-all')?.addEventListener('click', function () {
            allReleases.forEach(function (r) { r.open = false; });
          });

          function applySearch() {
            const q = (searchInput && searchInput.value ? searchInput.value : '').trim().toLowerCase();
            if (searchClear) searchClear.classList.toggle('is-visible', q.length > 0);
            if (!q) {
              allReleases.forEach(function (rel, idx) {
                rel.classList.remove('is-hidden');
                rel.open = defaultOpenState[idx];
                rel.querySelectorAll('.highlight-card, .pg-card, li').forEach(function (el) {
                  el.classList.remove('is-hidden');
                });
                const allBtn = rel.querySelector('.release-filter[data-filter="all"]');
                if (allBtn) allBtn.setAttribute('aria-pressed', 'true');
                rel.querySelectorAll('.release-filter:not([data-filter="all"])').forEach(function (b) {
                  b.setAttribute('aria-pressed', 'false');
                });
              });
              if (searchStatus) searchStatus.textContent = '';
              if (noResults) noResults.classList.remove('is-visible');
              return;
            }

            let totalHits = 0;
            let matchedReleases = 0;
            allReleases.forEach(function (rel) {
              let relHits = 0;
              rel.querySelectorAll('.highlight-card').forEach(function (card) {
                const hit = (card.textContent || '').toLowerCase().includes(q);
                card.classList.toggle('is-hidden', !hit);
                if (hit) relHits++;
              });
              rel.querySelectorAll('.pg-card').forEach(function (card) {
                const items = Array.from(card.querySelectorAll('li'));
                if (items.length === 0) {
                  const hit = (card.textContent || '').toLowerCase().includes(q);
                  card.classList.toggle('is-hidden', !hit);
                  if (hit) relHits++;
                  return;
                }
                let cardHits = 0;
                items.forEach(function (li) {
                  const hit = (li.textContent || '').toLowerCase().includes(q);
                  li.classList.toggle('is-hidden', !hit);
                  if (hit) cardHits++;
                });
                card.classList.toggle('is-hidden', cardHits === 0);
                relHits += cardHits;
              });
              const hasMatch = relHits > 0;
              rel.classList.toggle('is-hidden', !hasMatch);
              if (hasMatch) {
                rel.open = true;
                matchedReleases++;
                totalHits += relHits;
              }
            });
            if (searchStatus) {
              searchStatus.textContent = totalHits
                ? totalHits + ' match' + (totalHits === 1 ? '' : 'es') + ' in ' + matchedReleases + ' release' + (matchedReleases === 1 ? '' : 's')
                : '0 matches';
            }
            if (noResults) noResults.classList.toggle('is-visible', totalHits === 0);
          }

          searchInput?.addEventListener('input', applySearch);
          searchInput?.addEventListener('keydown', function (ev) {
            if (ev.key === 'Escape' && searchInput.value) {
              searchInput.value = '';
              applySearch();
            }
          });
          searchClear?.addEventListener('click', function () {
            if (!searchInput) return;
            searchInput.value = '';
            searchInput.focus();
            applySearch();
          });
          document.addEventListener('keydown', function (ev) {
            if (ev.key === '/' && document.activeElement !== searchInput && !ev.metaKey && !ev.ctrlKey && !ev.altKey) {
              ev.preventDefault();
              searchInput?.focus();
            }
          });
          document.querySelectorAll('#markdown-content a[href^="http"]').forEach(function (anchor) {
            const url = anchor.getAttribute('href');
            if (!url) return;
            anchor.setAttribute('data-external-href', url);
            anchor.setAttribute('href', '#');
          });
          if (typeof hljs !== 'undefined' && typeof hljs.highlightElement === 'function') {
            document.querySelectorAll('#markdown-content pre code').forEach(function (block) {
              try {
                hljs.highlightElement(block);
              } catch (e) {
                console.warn('[NexQL WhatsNew] code highlight skipped', e);
              }
            });
          }

          /** Resolve command id from href; packaged webviews may resolve command: as relative to a repo base URL. */
          function commandIdFromHref(href) {
            if (!href) return null;
            const i = href.indexOf('command:');
            if (i < 0) return null;
            let id = href.slice(i + 'command:'.length).split(/[?#]/)[0];
            id = decodeURIComponent(id);
            return id || null;
          }

          function isExternalHttp(href) {
            return typeof href === 'string' && /^https?:\\/\\//i.test(href);
          }

          document.addEventListener('click', (e) => {
            const btn = e.target && e.target.closest && e.target.closest('button');
            if (btn) {
              if (btn.hasAttribute('data-walkthrough')) {
                vscode.postMessage({ type: 'openWalkthrough' });
              } else if (btn.getAttribute('data-external-href')) {
                vscode.postMessage({ type: 'openExternal', url: btn.getAttribute('data-external-href') });
              } else if (btn.getAttribute('data-command')) {
                vscode.postMessage({ type: 'runCommand', command: btn.getAttribute('data-command') });
              }
              return;
            }
            const a = e.target && e.target.closest && e.target.closest('a');
            if (!a) return;
            const externalUrl = a.getAttribute('data-external-href');
            if (externalUrl) {
              e.preventDefault();
              e.stopPropagation();
              vscode.postMessage({ type: 'openExternal', url: externalUrl });
              return;
            }
            const href = a.getAttribute('href');
            const command = commandIdFromHref(href);
            if (command && command.startsWith('postgres-explorer.')) {
              e.preventDefault();
              e.stopPropagation();
              vscode.postMessage({ type: 'runCommand', command });
              return;
            }
            if (isExternalHttp(href)) {
              e.preventDefault();
              e.stopPropagation();
              vscode.postMessage({ type: 'openExternal', url: href });
            }
          }, true);
        </script>
      </body>
      </html>
    `;
  }

  private async getChangelogContent(): Promise<string> {
    const variants = ['CHANGELOG.md', 'changelog.md', 'Changelog.md'];

    for (const variant of variants) {
      try {
        const changelogPath = path.join(this.extensionUri.fsPath, variant);
        return await fs.promises.readFile(changelogPath, 'utf8');
      } catch {
        // Try next variant
      }
    }

    let files: string[] = [];
    try {
      files = await fs.promises.readdir(this.extensionUri.fsPath);
    } catch {
      files = ['(unable to list directory)'];
    }

    return `# Error\nUnable to load CHANGELOG.md\n\nExtension path: \`${this.extensionUri.fsPath}\`\n\nFiles in extension root:\n${files.map(f => `- ${f}`).join('\n')}`;
  }
}
