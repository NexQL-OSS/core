import { expect } from 'chai';
import * as fs from 'fs';
import * as path from 'path';
import * as sinon from 'sinon';
import * as vscode from 'vscode';
import {
  DESKTOP_BANNER_COPY,
  DESKTOP_BANNER_DISMISSED_KEY,
  DESKTOP_BANNER_SCHEME,
  DESKTOP_DOWNLOAD_URL,
  DESKTOP_RELEASES_URL,
  DISMISS_DESKTOP_BANNER_COMMAND,
  OPEN_DESKTOP_DOWNLOAD_COMMAND,
  shouldShowDesktopBanner,
  withUtm,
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

  it('keeps the link constants https on the expected hosts', () => {
    for (const url of [DESKTOP_DOWNLOAD_URL, DESKTOP_RELEASES_URL]) {
      expect(new URL(url).protocol).to.equal('https:');
    }
    expect(new URL(DESKTOP_DOWNLOAD_URL).host).to.equal('nexql.astrx.dev');
    expect(new URL(DESKTOP_DOWNLOAD_URL).pathname).to.equal('/desktop/download');
    expect(new URL(DESKTOP_RELEASES_URL).host).to.equal('github.com');
    expect(new URL(DESKTOP_RELEASES_URL).pathname).to.equal('/NexQL-OSS/desktop/releases/latest');
  });

  it('tags website links with UTM parameters and leaves other hosts alone', () => {
    const tagged = new URL(withUtm(DESKTOP_DOWNLOAD_URL, 'explorer_banner'));
    expect(tagged.host).to.equal('nexql.astrx.dev');
    expect(tagged.pathname).to.equal('/desktop/download');
    expect(tagged.searchParams.get('utm_source')).to.equal('vscode');
    expect(tagged.searchParams.get('utm_medium')).to.equal('extension');
    expect(tagged.searchParams.get('utm_campaign')).to.equal('in_product');
    expect(tagged.searchParams.get('utm_content')).to.equal('explorer_banner');
    expect(withUtm(DESKTOP_RELEASES_URL, 'whats_new')).to.equal(DESKTOP_RELEASES_URL);
    expect(withUtm('not a url', 'whats_new')).to.equal('not a url');
  });

  it('shows the Explorer banner unless dismissed or in web UI', () => {
    expect(shouldShowDesktopBanner(false, vscode.UIKind.Desktop)).to.be.true;
    expect(shouldShowDesktopBanner(true, vscode.UIKind.Desktop)).to.be.false;
    expect(shouldShowDesktopBanner(false, vscode.UIKind.Web)).to.be.false;
  });

  function withConnections(count: number): void {
    const conns = Array.from({ length: count }, (_, i) => ({ id: `c${i}`, name: `conn${i}`, host: 'localhost', port: 5432 }));
    (vscode.workspace.getConfiguration as sinon.SinonStub).returns({
      get: (key: string) => (key === 'postgresExplorer.connections' ? conns : []),
    } as unknown as vscode.WorkspaceConfiguration);
  }

  it('adds a clickable banner row below the connections, not a TreeView.message', async () => {
    withConnections(1);
    const provider = createProvider();
    const root = await provider.getChildren(undefined);
    const banner = root[root.length - 1];

    expect(banner.type).to.equal('desktop-banner');
    expect(banner.contextValue).to.equal('desktop-banner');
    expect(banner.command?.command).to.equal(OPEN_DESKTOP_DOWNLOAD_COMMAND);
    expect(banner.collapsibleState).to.equal(vscode.TreeItemCollapsibleState.None);
    expect(root.slice(0, -1).every((i) => i.type !== 'desktop-banner')).to.be.true;
    expect(banner.resourceUri?.scheme).to.equal(DESKTOP_BANNER_SCHEME);
  });

  it('leaves an empty tree empty so the welcome view (and its Desktop link) shows', async () => {
    withConnections(0);
    const root = await createProvider().getChildren(undefined);
    expect(root.some((i) => i.type === 'desktop-banner')).to.be.false;
  });

  it('never assigns a MarkdownString to TreeView.message anywhere in src', () => {
    const walk = (dir: string): string[] =>
      fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
        e.isDirectory() ? (e.name === 'test' ? [] : walk(path.join(dir, e.name))) : e.name.endsWith('.ts') ? [path.join(dir, e.name)] : []);
    const offenders = walk(path.resolve(__dirname, '../..')).filter((f) =>
      /\.message\s*=\s*(new\s+vscode\.MarkdownString|build\w*Markdown)/i.test(fs.readFileSync(f, 'utf8')));
    expect(offenders).to.deep.equal([]);
  });

  it('dismiss persists to global state and removes the row', async () => {
    withConnections(1);
    const provider = createProvider();
    const before = await provider.getChildren(undefined);
    expect(before[before.length - 1].type).to.equal('desktop-banner');

    globalGetStub.callsFake((key: string, d?: unknown) => (key === DESKTOP_BANNER_DISMISSED_KEY ? true : d));
    await provider.dismissDesktopBanner();

    expect(globalUpdateStub.calledOnceWithExactly(DESKTOP_BANNER_DISMISSED_KEY, true)).to.be.true;
    expect((await provider.getChildren(undefined)).some((i) => i.type === 'desktop-banner')).to.be.false;
  });

  it('hides the banner row when running as a web extension', async () => {
    withConnections(1);
    uiKindStub.value(vscode.UIKind.Web);
    const root = await createProvider().getChildren(undefined);
    expect(root.some((i) => i.type === 'desktop-banner')).to.be.false;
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
    expect(html).to.contain(`data-external-href="${withUtm(DESKTOP_DOWNLOAD_URL, 'whats_new_desktop').replace(/&/g, '&amp;')}"`);
    expect(html).to.contain(`data-external-href="${DESKTOP_RELEASES_URL}"`);
    expect(html).to.contain('aria-label="Download NexQL Desktop"');
    expect(html).to.contain('aria-label="All NexQL Desktop releases"');
    expect(html).to.contain('>Download</button>');
    expect(html).to.contain('>All releases</a>');
    expect(html.indexOf('</header>')).to.be.lessThan(html.indexOf('class="desktop-banner'));
    expect(html.indexOf('class="desktop-banner')).to.be.lessThan(html.indexOf('class="notes-toolbar"'));
  });

  it('declares both banner commands once and keeps them in the Command Palette', () => {
    const manifest = JSON.parse(
      fs.readFileSync(path.resolve(__dirname, '../../../package.json'), 'utf8')
    ) as {
      contributes: {
        commands: Array<{ command: string }>;
        menus: { commandPalette: Array<{ command: string; when: string }>; 'view/item/context': Array<{ command: string; when: string; group: string }> };
      };
    };
    for (const command of [OPEN_DESKTOP_DOWNLOAD_COMMAND, DISMISS_DESKTOP_BANNER_COMMAND]) {
      expect(manifest.contributes.commands.filter((c) => c.command === command)).to.have.lengthOf(1);
      expect(manifest.contributes.menus.commandPalette.map((e) => e.command)).to.not.include(command);
    }
    expect(manifest.contributes.menus['view/item/context']).to.deep.include({
      command: DISMISS_DESKTOP_BANNER_COMMAND,
      when: 'view == postgresExplorer && viewItem == desktop-banner',
      group: 'inline@1',
    });
  });
});
