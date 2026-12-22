import * as vscode from 'vscode';
import { environmentLabel } from './constants';
import type { SentinelEnvironment, SentinelSettings } from './types';

const THEME_SNAPSHOT_KEY = 'nexql.sentinel.themeSnapshot.v1';
const AUTO_CONFIRMED_KEY = 'nexql.sentinel.themeSwap.autoConfirmed';

/** Detection defaults, by theme id. NexQL Themes keeps each id equal to the label it shipped with. */
const SENTINEL_THEMES: Array<[SentinelEnvironment, string, string]> = [
  ['production', 'NexQL Sentinel Prod', 'NexQL Sentinel Prod Light'],
  ['staging', 'NexQL Sentinel Staging', 'NexQL Sentinel Staging Light'],
  ['development', 'NexQL Sentinel Dev', 'NexQL Sentinel Dev Light'],
];

export interface InstalledTheme {
  /** `id ?? label`: the value VS Code expects in `workbench.colorTheme`. */
  key: string;
  label: string;
  light: boolean;
}

export interface ThemeSwapApplyOptions {
  isTransition?: boolean;
}

/**
 * Optional full workbench theme swap on environment transition (Layer 3).
 * Restores the user's prior theme when the Sentinel gate closes.
 */
export class SentinelThemeSwapService implements vscode.Disposable {
  private appliedForEnvironment: SentinelEnvironment | undefined;
  private swappedBySentinel = false;
  private applyingTheme = false;
  private pendingSwap: SentinelEnvironment | undefined;
  private missingThemeReported = false;
  private readonly disposables: vscode.Disposable[] = [];

  constructor(private readonly extensionContext: vscode.ExtensionContext) {
    this.disposables.push(
      vscode.workspace.onDidChangeConfiguration((e) => {
        if (e.affectsConfiguration('workbench.colorTheme')) {
          void this.onUserColorThemeChanged();
        }
      }),
    );
  }

  get isActive(): boolean {
    return this.swappedBySentinel && !!this.appliedForEnvironment;
  }

  isAppliedFor(environment: SentinelEnvironment): boolean {
    return this.swappedBySentinel && this.appliedForEnvironment === environment;
  }

  async applyForEnvironment(
    environment: SentinelEnvironment,
    settings: SentinelSettings,
    options: ThemeSwapApplyOptions = {},
  ): Promise<void> {
    if (!settings.themeSwapEnabled) {
      await this.restore(settings);
      return;
    }

    const stored = settings.themeSwapThemes[environment];
    if (!stored) {
      return;
    }
    const theme = this.findTheme(stored);
    if (!theme) {
      this.reportMissingTheme(environment, stored);
      return;
    }

    // Rewriting the setting re-runs the sync, so a swap that is still being asked about must not ask twice.
    if (this.pendingSwap === environment) {
      return;
    }
    this.pendingSwap = environment;
    try {
      await this.rewriteStoredValues();
      await this.swapTo(environment, theme, settings, options);
    } finally {
      this.pendingSwap = undefined;
    }
  }

  private async swapTo(
    environment: SentinelEnvironment,
    theme: InstalledTheme,
    settings: SentinelSettings,
    options: ThemeSwapApplyOptions,
  ): Promise<void> {
    const currentTheme = vscode.workspace.getConfiguration('workbench').get<string>('colorTheme');

    if (
      !options.isTransition
      && this.swappedBySentinel
      && this.appliedForEnvironment === environment
      && currentTheme === theme.key
    ) {
      return;
    }

    if (currentTheme === theme.key) {
      return;
    }

    if (settings.themeSwapMode === 'auto') {
      const confirmed = this.extensionContext.globalState.get<boolean>(AUTO_CONFIRMED_KEY, false);
      if (!confirmed) {
        const accept = await vscode.window.showWarningMessage(
          'Sentinel can switch your entire VS Code color theme when the notebook environment changes. Enable automatic theme swap?',
          { modal: true },
          'Enable Auto Swap',
          'Keep Suggest Mode',
        );
        if (accept === 'Enable Auto Swap') {
          await this.extensionContext.globalState.update(AUTO_CONFIRMED_KEY, true);
        } else {
          await vscode.workspace
            .getConfiguration('postgresExplorer.sentinel')
            .update('themeSwap.mode', 'suggest', vscode.ConfigurationTarget.Global);
          await this.suggestSwap(environment, theme, currentTheme, settings);
          return;
        }
      }
      await this.captureSnapshotIfNeeded(currentTheme, settings);
      await this.setColorTheme(theme.key);
      this.appliedForEnvironment = environment;
      this.swappedBySentinel = true;
      return;
    }

    await this.suggestSwap(environment, theme, currentTheme, settings);
  }

  async restore(settings?: SentinelSettings): Promise<void> {
    const stored = this.extensionContext.globalState.get<string>(THEME_SNAPSHOT_KEY);
    const snapshot = stored && (this.findTheme(stored)?.key ?? stored);
    this.appliedForEnvironment = undefined;
    this.swappedBySentinel = false;

    const resolvedSettings = settings ?? this.readSettingsFromConfig();
    if (!snapshot || this.isSentinelTheme(snapshot, resolvedSettings)) {
      await this.extensionContext.globalState.update(THEME_SNAPSHOT_KEY, undefined);
      return;
    }

    const current = vscode.workspace.getConfiguration('workbench').get<string>('colorTheme');
    if (current !== snapshot) {
      await this.setColorTheme(snapshot);
    }
    await this.extensionContext.globalState.update(THEME_SNAPSHOT_KEY, undefined);
  }

  /** Keeps the entries that match an installed theme, as theme keys. */
  validateThemeLabels(themes: Record<string, string>): Record<string, string> {
    const installed = this.listInstalledThemes();
    const valid: Record<string, string> = {};
    for (const [env, value] of Object.entries(themes)) {
      const theme = value ? this.findTheme(value, installed) : undefined;
      if (theme) {
        valid[env] = theme.key;
      }
    }
    return valid;
  }

  listInstalledThemes(): InstalledTheme[] {
    const themes = new Map<string, InstalledTheme>();
    for (const ext of vscode.extensions.all) {
      const contributes = ext.packageJSON?.contributes?.themes;
      if (!Array.isArray(contributes)) {
        continue;
      }
      for (const theme of contributes) {
        const key = theme?.id ?? theme?.label;
        if (key) {
          themes.set(String(key), {
            key: String(key),
            label: String(theme.label ?? key),
            light: theme.uiTheme === 'vs' || theme.uiTheme === 'hc-light',
          });
        }
      }
    }
    return [...themes.values()].sort((a, b) => a.label.localeCompare(b.label));
  }

  /** The Sentinel themes to offer: the light variants when the user works in a light theme. */
  detectNexqlSentinelThemes(): Partial<Record<SentinelEnvironment, string>> {
    const installed = this.listInstalledThemes();
    const light = this.isUserThemeLight(installed);
    const map: Partial<Record<SentinelEnvironment, string>> = {};
    for (const [env, darkId, lightId] of SENTINEL_THEMES) {
      const theme = (light ? this.findTheme(lightId, installed) : undefined) ?? this.findTheme(darkId, installed);
      if (theme) {
        map[env] = theme.key;
      }
    }
    return map;
  }

  isNexqlThemesExtensionInstalled(): boolean {
    return vscode.extensions.all.some((ext) => ext.id === 'ric-v.nexql-themes' || ext.id.endsWith('.nexql-themes'));
  }

  private findTheme(value: string, installed = this.listInstalledThemes()): InstalledTheme | undefined {
    return installed.find((t) => t.key === value) ?? installed.find((t) => t.label === value);
  }

  /** While Sentinel has swapped the theme, the user's own theme is the one in the snapshot. */
  private isUserThemeLight(installed: InstalledTheme[]): boolean {
    const snapshot = this.extensionContext.globalState.get<string>(THEME_SNAPSHOT_KEY);
    const own = snapshot ? this.findTheme(snapshot, installed) : undefined;
    if (own) {
      return own.light;
    }
    const kind = vscode.window.activeColorTheme?.kind;
    return kind === vscode.ColorThemeKind.Light || kind === vscode.ColorThemeKind.HighContrastLight;
  }

  /** Rewrites theme labels stored in the settings and in the snapshot to theme keys. */
  private async rewriteStoredValues(): Promise<void> {
    const installed = this.listInstalledThemes();
    const toKey = (value: string) => this.findTheme(value, installed)?.key ?? value;

    const snapshot = this.extensionContext.globalState.get<string>(THEME_SNAPSHOT_KEY);
    if (snapshot && toKey(snapshot) !== snapshot) {
      await this.extensionContext.globalState.update(THEME_SNAPSHOT_KEY, toKey(snapshot));
    }

    const config = vscode.workspace.getConfiguration('postgresExplorer.sentinel');
    const inspected = config.inspect<Record<string, string>>('themeSwap.themes');
    const scopes: Array<[Record<string, string> | undefined, vscode.ConfigurationTarget]> = [
      [inspected?.globalValue, vscode.ConfigurationTarget.Global],
      [inspected?.workspaceValue, vscode.ConfigurationTarget.Workspace],
    ];
    for (const [value, target] of scopes) {
      const entries = Object.entries(value ?? {});
      if (entries.some(([, theme]) => toKey(theme) !== theme)) {
        const next = Object.fromEntries(entries.map(([env, theme]) => [env, toKey(theme)]));
        await config.update('themeSwap.themes', next, target);
      }
    }
  }

  private reportMissingTheme(environment: SentinelEnvironment, value: string): void {
    if (this.missingThemeReported) {
      return;
    }
    this.missingThemeReported = true;
    void vscode.window.showWarningMessage(
      `Sentinel: the ${environmentLabel(environment)} color theme "${value}" is not installed, so the theme was not switched.`,
      'Choose theme',
    ).then((choice) => {
      if (choice === 'Choose theme') {
        void vscode.commands.executeCommand('postgres-explorer.settingsHub', { section: 'sentinel' });
      }
    });
  }

  private async suggestSwap(
    environment: SentinelEnvironment,
    theme: InstalledTheme,
    currentTheme: string | undefined,
    settings: SentinelSettings,
  ): Promise<void> {
    const envLabel = environmentLabel(environment);
    const choice = await vscode.window.showInformationMessage(
      `${envLabel}: switch color theme to "${theme.label}"?`,
      'Apply Theme',
      'Dismiss',
    );
    if (choice !== 'Apply Theme') {
      return;
    }
    await this.captureSnapshotIfNeeded(currentTheme, settings);
    await this.setColorTheme(theme.key);
    this.appliedForEnvironment = environment;
    this.swappedBySentinel = true;
  }

  private async onUserColorThemeChanged(): Promise<void> {
    if (this.applyingTheme || !this.swappedBySentinel || !this.appliedForEnvironment) {
      return;
    }

    const settings = this.readSettingsFromConfig();
    const stored = settings.themeSwapThemes[this.appliedForEnvironment];
    const expected = stored && (this.findTheme(stored)?.key ?? stored);
    const current = vscode.workspace.getConfiguration('workbench').get<string>('colorTheme');
    if (!expected || current === expected) {
      return;
    }

    await this.extensionContext.globalState.update(THEME_SNAPSHOT_KEY, current);
    this.swappedBySentinel = false;
    this.appliedForEnvironment = undefined;
  }

  private async captureSnapshotIfNeeded(
    currentTheme: string | undefined,
    settings: SentinelSettings,
  ): Promise<void> {
    if (this.extensionContext.globalState.get(THEME_SNAPSHOT_KEY) || !currentTheme) {
      return;
    }
    if (this.isSentinelTheme(currentTheme, settings)) {
      return;
    }
    await this.extensionContext.globalState.update(
      THEME_SNAPSHOT_KEY,
      this.findTheme(currentTheme)?.key ?? currentTheme,
    );
  }

  private isSentinelTheme(value: string, settings: SentinelSettings): boolean {
    const installed = this.listInstalledThemes();
    const toKey = (theme: string) => this.findTheme(theme, installed)?.key ?? theme;
    const ours = [
      ...Object.values(settings.themeSwapThemes),
      ...SENTINEL_THEMES.flatMap(([, darkId, lightId]) => [darkId, lightId]),
    ];
    return ours.some((theme) => !!theme && toKey(theme) === toKey(value));
  }

  private readSettingsFromConfig(): SentinelSettings {
    const config = vscode.workspace.getConfiguration('postgresExplorer.sentinel');
    return {
      enabled: config.get<boolean>('enabled', true),
      statusBarAccent: config.get<boolean>('statusBarAccent', true),
      notebookContextStrip: config.get<boolean>('notebookContextStrip', true),
      chromeAccent: config.get<boolean>('chromeAccent', true),
      tabBadges: config.get<boolean>('tabBadges', true),
      chatEnvChip: config.get<boolean>('chatEnvChip', true),
      notifyOnTransition: config.get<boolean>('notifyOnTransition', false),
      themeSwapEnabled: config.get<boolean>('themeSwap.enabled', false),
      themeSwapMode: config.get<'suggest' | 'auto'>('themeSwap.mode', 'suggest'),
      themeSwapThemes: config.get<Record<string, string>>('themeSwap.themes', {}),
    };
  }

  private async setColorTheme(key: string): Promise<void> {
    this.applyingTheme = true;
    try {
      await vscode.workspace
        .getConfiguration('workbench')
        .update('colorTheme', key, vscode.ConfigurationTarget.Global);
    } finally {
      setTimeout(() => {
        this.applyingTheme = false;
      }, 0);
    }
  }

  dispose(): void {
    void this.restore();
    this.disposables.forEach((d) => d.dispose());
  }
}
