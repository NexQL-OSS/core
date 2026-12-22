import { expect } from 'chai';
import * as sinon from 'sinon';
import * as vscode from 'vscode';

import { SentinelThemeSwapService } from '../../features/sentinel/SentinelThemeSwapService';
import type { SentinelSettings } from '../../features/sentinel/types';

const SNAPSHOT_KEY = 'nexql.sentinel.themeSnapshot.v1';
const PROD = 'NexQL Sentinel Prod';

interface ThemeContribution {
  id?: string;
  label: string;
  uiTheme: string;
}

const dark = (label: string, id?: string): ThemeContribution => ({ label, id, uiTheme: 'vs-dark' });
const light = (label: string, id?: string): ThemeContribution => ({ label, id, uiTheme: 'vs' });
const userTheme = dark('My Theme');

describe('SentinelThemeSwapService', () => {
  const window = vscode.window as any;
  const extensions = vscode.extensions as any;
  let sandbox: sinon.SinonSandbox;
  let previousAll: unknown;
  let previousKind: unknown;
  let colorTheme: string;
  let storedThemes: Record<string, string>;
  let state: Map<string, unknown>;
  let service: SentinelThemeSwapService;
  let information: sinon.SinonStub;
  let warning: sinon.SinonStub;
  let execute: sinon.SinonStub;

  function install(...themes: ThemeContribution[]): void {
    extensions.all = [{ id: 'ric-v.nexql-themes', packageJSON: { contributes: { themes: [userTheme, ...themes] } } }];
  }

  function settings(): SentinelSettings {
    return {
      enabled: true,
      statusBarAccent: true,
      notebookContextStrip: true,
      chromeAccent: true,
      tabBadges: true,
      chatEnvChip: true,
      notifyOnTransition: false,
      themeSwapEnabled: true,
      themeSwapMode: 'suggest',
      themeSwapThemes: { ...storedThemes },
    };
  }

  const swapToProduction = () => service.applyForEnvironment('production', settings(), { isTransition: true });

  beforeEach(() => {
    sandbox = sinon.createSandbox();
    previousAll = extensions.all;
    previousKind = window.activeColorTheme;
    window.activeColorTheme = { kind: vscode.ColorThemeKind.Dark };
    colorTheme = 'My Theme';
    storedThemes = {};
    state = new Map();

    sandbox.stub(vscode.workspace, 'getConfiguration').callsFake(((section: string) => ({
      get: (key: string, fallback: unknown) => {
        if (section === 'workbench' && key === 'colorTheme') {
          return colorTheme;
        }
        return key === 'themeSwap.themes' ? { ...storedThemes } : fallback;
      },
      inspect: (key: string) => (key === 'themeSwap.themes' ? { globalValue: { ...storedThemes } } : undefined),
      update: async (key: string, value: any) => {
        if (section === 'workbench' && key === 'colorTheme') {
          colorTheme = value;
        } else if (key === 'themeSwap.themes') {
          storedThemes = value;
        }
      },
    })) as any);
    information = sandbox.stub(window, 'showInformationMessage').resolves('Apply Theme');
    if (!window.showWarningMessage) {
      window.showWarningMessage = async () => undefined;
    }
    warning = sandbox.stub(window, 'showWarningMessage').resolves(undefined);
    execute = sandbox.stub(vscode.commands, 'executeCommand').resolves(undefined);

    service = new SentinelThemeSwapService({
      globalState: {
        get: (key: string, fallback?: unknown) => (state.has(key) ? state.get(key) : fallback),
        update: async (key: string, value: unknown) => {
          state.set(key, value);
        },
      },
    } as any);
  });

  afterEach(() => {
    sandbox.restore();
    extensions.all = previousAll;
    window.activeColorTheme = previousKind;
  });

  const matching: Array<[string, ThemeContribution, string]> = [
    ['a theme with a label only', dark(PROD), PROD],
    ['a theme whose id equals its label', dark(PROD, PROD), PROD],
    ['a theme with an id and a renamed label', dark('NexQL Production', PROD), PROD],
  ];
  for (const [name, theme, key] of matching) {
    it(`swaps to ${name} and restores the user theme`, async () => {
      install(theme);
      storedThemes = { production: PROD };

      await swapToProduction();
      expect(colorTheme).to.equal(key);

      await service.restore(settings());
      expect(colorTheme).to.equal('My Theme');
      expect(warning.called).to.equal(false);
    });
  }

  it('reports a removed theme once per session, with a Choose theme button', async () => {
    install();
    storedThemes = { production: PROD, staging: 'Gone Too' };
    warning.resolves('Choose theme');

    await swapToProduction();
    await swapToProduction();
    await service.applyForEnvironment('staging', settings(), { isTransition: true });

    expect(colorTheme).to.equal('My Theme');
    expect(warning.callCount).to.equal(1);
    expect(warning.firstCall.args).to.include('Choose theme');
    expect(execute.calledWith('postgres-explorer.settingsHub', { section: 'sentinel' })).to.equal(true);
  });

  it('rewrites a stored label to the theme id in the setting and the snapshot', async () => {
    install(dark('NexQL Production', 'sentinel-prod'), dark('Mine Renamed', 'mine-id'));
    storedThemes = { production: 'NexQL Production' };
    state.set(SNAPSHOT_KEY, 'Mine Renamed');

    await swapToProduction();

    expect(colorTheme).to.equal('sentinel-prod');
    expect(storedThemes).to.deep.equal({ production: 'sentinel-prod' });
    expect(state.get(SNAPSHOT_KEY)).to.equal('mine-id');
  });

  it('keeps the swap when a renamed theme reports its own id as the current theme', async () => {
    install(dark('NexQL Production', PROD));
    storedThemes = { production: 'NexQL Production' };
    await swapToProduction();
    await new Promise((resolve) => setTimeout(resolve, 5));

    await (service as any).onUserColorThemeChanged();

    expect(service.isAppliedFor('production')).to.equal(true);
    expect(information.callCount).to.equal(1);
  });

  const allSentinel = [
    dark(PROD, PROD),
    dark('NexQL Sentinel Staging', 'NexQL Sentinel Staging'),
    dark('NexQL Sentinel Dev', 'NexQL Sentinel Dev'),
    light('NexQL Sentinel Prod Light', 'NexQL Sentinel Prod Light'),
    light('NexQL Sentinel Staging Light', 'NexQL Sentinel Staging Light'),
    light('NexQL Sentinel Dev Light', 'NexQL Sentinel Dev Light'),
  ];

  it('offers the light Sentinel themes to a user with a light theme', () => {
    install(...allSentinel);
    window.activeColorTheme = { kind: vscode.ColorThemeKind.Light };

    expect(service.detectNexqlSentinelThemes()).to.deep.equal({
      production: 'NexQL Sentinel Prod Light',
      staging: 'NexQL Sentinel Staging Light',
      development: 'NexQL Sentinel Dev Light',
    });
  });

  it('offers the dark Sentinel themes to a user with a dark theme', () => {
    install(...allSentinel);

    expect(service.detectNexqlSentinelThemes()).to.deep.equal({
      production: PROD,
      staging: 'NexQL Sentinel Staging',
      development: 'NexQL Sentinel Dev',
    });
  });
});
