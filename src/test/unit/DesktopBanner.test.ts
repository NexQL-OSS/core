import { expect } from 'chai';
import * as fs from 'fs';
import * as path from 'path';
import * as sinon from 'sinon';
import * as vscode from 'vscode';
import {
  DESKTOP_BANNER_COPY,
  DESKTOP_BANNER_DISMISSED_KEY,
  DESKTOP_DOWNLOAD_URL,
  DESKTOP_RELEASES_URL,
  DISMISS_DESKTOP_BANNER_COMMAND,
  OPEN_DESKTOP_DOWNLOAD_COMMAND,
  shouldShowDesktopBanner,
} from '../../common/desktopLinks';
import { DatabaseTreeProvider } from '../../providers/DatabaseTreeProvider';
import { WhatsNewManager } from '../../activation/WhatsNewManager';

describe('NexQL Desktop banners', () => {
  let sandbox: sinon.SinonSandbox;
  let globalGetStub: sinon.SinonStub;
  let globalUpdateStub: sinon.SinonStub;
  let uiKindStub: sinon.SinonStub;

  beforeEach(() => {
    sandbox = sinon.createSandbox();
    const configGetStub = sandbox.stub().returns([]);
    sandbox.stub(vscode.workspace, 'getConfiguration').returns({
      get: configGetStub,
    } as unknown as vscode.WorkspaceConfiguration);
    globalGetStub = sandbox.stub().callsFake((_key: string, defaultValue?: unknown) => defaultValue);
    globalUpdateStub = sandbox.stub().resolves();
    uiKindStub = sandbox.stub(vscode.env, 'uiKind');
    uiKindStub.value(vscode.UIKind.Desktop);
  });

  afterEach(() => {
    sandbox.restore();
  });

  function createProvider(): DatabaseTreeProvider {
    const context = {
      subscriptions: [],
      extensionUri: vscode.Uri.file('/test/ext'),
      globalState: { get: globalGetStub, update: globalUpdateStub },
    } as unknown as vscode.ExtensionContext;
    return new DatabaseTreeProvider(context);
  }

  function createTreeView(): vscode.TreeView<never> {
    return {
      reveal: async () => undefined,
      message: undefined as string | vscode.MarkdownString | undefined,
    } as unknown as vscode.TreeView<never>;
  }

  it('keeps the link constants https on the expected hosts', () => {
    for (const url of [DESKTOP_DOWNLOAD_URL, DESKTOP_RELEASES_URL]) {
      expect(new URL(url).protocol).to.equal('https:');
    }
    expect(new URL(DESKTOP_DOWNLOAD_URL).host).to.equal('nexql.astrx.dev');
    expect(new URL(DESKTOP_DOWNLOAD_URL).pathname).to.equal('/desktop/download');
    expect(new URL(DESKTOP_RELEASES_URL).host).to.equal('github.com');
    expect(new URL(DESKTOP_RELEASES_URL).pathname).to.equal('/NexQL-OSS/desktop/releases/latest');
  });

  it('shows the Explorer banner unless dismissed or in web UI', () => {
    expect(shouldShowDesktopBanner(false, vscode.UIKind.Desktop)).to.be.true;
    expect(shouldShowDesktopBanner(true, vscode.UIKind.Desktop)).to.be.false;
    expect(shouldShowDesktopBanner(false, vscode.UIKind.Web)).to.be.false;
  });

  it('trusts exactly the two banner commands in the Explorer message', () => {
    const provider = createProvider();
    const treeView = createTreeView();
    provider.setTreeView(treeView);

    const message = treeView.message as vscode.MarkdownString;
    expect(message).to.be.instanceOf(vscode.MarkdownString);
    expect(message.value).to.contain(DESKTOP_BANNER_COPY);
    expect(message.value).to.contain(`command:${OPEN_DESKTOP_DOWNLOAD_COMMAND}`);
    expect(message.value).to.contain(`command:${DISMISS_DESKTOP_BANNER_COMMAND}`);
    expect(message.isTrusted).to.deep.equal({
      enabledCommands: [OPEN_DESKTOP_DOWNLOAD_COMMAND, DISMISS_DESKTOP_BANNER_COMMAND],
    });
    expect(message.isTrusted).to.not.equal(true);
    expect(message.supportThemeIcons).to.be.true;
  });

  it('dismiss persists to global state and clears the Explorer message', async () => {
    const provider = createProvider();
    const treeView = createTreeView();
    provider.setTreeView(treeView);
    expect(treeView.message).to.not.be.undefined;

    await provider.dismissDesktopBanner();

    expect(globalUpdateStub.calledOnceWithExactly(DESKTOP_BANNER_DISMISSED_KEY, true)).to.be.true;
    expect(treeView.message).to.be.undefined;
  });

  it('stays hidden when the banner was previously dismissed', () => {
    globalGetStub.callsFake((key: string, defaultValue?: unknown) =>
      key === DESKTOP_BANNER_DISMISSED_KEY ? true : defaultValue
    );
    const provider = createProvider();
    const treeView = createTreeView();
    provider.setTreeView(treeView);

    expect(treeView.message).to.be.undefined;
  });

  it('hides the Explorer banner when running as a web extension', () => {
    uiKindStub.value(vscode.UIKind.Web);
    const provider = createProvider();
    const treeView = createTreeView();
    provider.setTreeView(treeView);

    expect(treeView.message).to.be.undefined;
  });

  it("renders the What's New banner with the expected links and copy", async () => {
    sandbox.stub(vscode.workspace.fs, 'readFile').resolves(new Uint8Array());
    const context = {
      extension: {
        packageJSON: {
          homepage: 'https://nexql.astrx.dev/',
          bugs: { url: 'https://github.com/NexQL-OSS/core/issues' },
          repository: { url: 'https://github.com/NexQL-OSS/core' },
        },
      },
      globalState: { get: globalGetStub, update: globalUpdateStub },
    } as unknown as vscode.ExtensionContext;
    const manager = new WhatsNewManager(context, vscode.Uri.file('/nonexistent-nexql-desktop-test'));
    const webview = { asWebviewUri: (uri: vscode.Uri) => uri } as unknown as vscode.Webview;
    // getWebviewContent is private; the HTML assertions need to call it directly.
    const managerInternals = manager as unknown as {
      getWebviewContent(webview: vscode.Webview, version: string): Promise<string>;
    };
    const getWebviewContent = managerInternals.getWebviewContent.bind(manager);

    const html = await getWebviewContent(webview, '1.0.0');

    expect(html).to.contain('class="desktop-banner pg-card"');
    expect(html).to.contain(DESKTOP_BANNER_COPY);
    expect(html).to.contain(`data-external-href="${DESKTOP_DOWNLOAD_URL}"`);
    expect(html).to.contain(`data-external-href="${DESKTOP_RELEASES_URL}"`);
    expect(html).to.contain('aria-label="Download NexQL Desktop"');
    expect(html).to.contain('aria-label="All NexQL Desktop releases"');
    expect(html).to.contain('>Download</button>');
    expect(html).to.contain('>All releases</a>');
    expect(html.indexOf('</header>')).to.be.lessThan(html.indexOf('class="desktop-banner'));
    expect(html.indexOf('class="desktop-banner')).to.be.lessThan(html.indexOf('class="notes-toolbar"'));
  });

  it('declares both banner commands once and hides them from the Command Palette', () => {
    const manifest = JSON.parse(
      fs.readFileSync(path.resolve(__dirname, '../../../package.json'), 'utf8')
    ) as {
      contributes: {
        commands: Array<{ command: string }>;
        menus: { commandPalette: Array<{ command: string; when: string }> };
      };
    };
    for (const command of [OPEN_DESKTOP_DOWNLOAD_COMMAND, DISMISS_DESKTOP_BANNER_COMMAND]) {
      expect(manifest.contributes.commands.filter((c) => c.command === command)).to.have.lengthOf(1);
      expect(manifest.contributes.menus.commandPalette).to.deep.include({ command, when: 'false' });
    }
  });
});
