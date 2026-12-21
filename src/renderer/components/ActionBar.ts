import { prefersReducedMotion } from '../../ui/theme/motion';
import { isProBuild } from '../../common/buildTier';
import { ensureRendererBrandStyles } from '../../ui/renderer/rendererStyles';
import { EXPORT_MENU_Z_INDEX, positionExportDropdown } from '../features/export';
import {
  RESULT_TOOLBAR_ICON_CLASS,
  RESULT_TOOLBAR_SPARKLE_PX,
  applyResultRowToolStyle,
  attachResultRowToolInteractions,
  fillRowToolButton,
  fillToolbarButtonContent,
  type ResultToolbarGlyph,
  resultToolbarSvg,
} from './ResultToolbarUi';

export interface ActionBarOptions {
  onSelectAll: () => void;
  onCopy: () => void;
  onImport: () => void;
  onExport: (exportBtn: HTMLElement) => void;
  onSendToChat: () => void;
  onAnalyzeWithAI: () => void;
  onOptimize: () => void;
}

export interface AiMenuOptions {
  onSendToChat: () => void;
  onAnalyzeWithAI: () => void;
  onOptimize: () => void;
}

export interface ActionsMenuOptions {
  onSendToChat: () => void;
  onSaveQuery: () => void;
  onRunFullDataset: () => void;
  onExplainAnalyze: () => void;
}

export interface ActionBarParts {
  container: HTMLElement;
  primaryTools: HTMLElement;
  rightGroup: HTMLElement;
}

const AI_MENU_STYLE_ID = 'pg-ai-menu-btn-styles';

const ROW_TOOL_COPY_FEEDBACK_MS = 2500;

function ensureAiMenuButtonStyles(): void {
  // The AI / Actions pill is styled by the shared renderer stylesheet (static accent border,
  // no animated ring); the legacy style id stays so repeated calls remain idempotent.
  ensureRendererBrandStyles();
  if (typeof document === 'undefined') return;
  if (document.getElementById(AI_MENU_STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = AI_MENU_STYLE_ID;
  style.textContent = '/* pg-ai-menu-btn styles: see rendererStyles.ts */';
  document.head.appendChild(style);
}

export type RowToolsOptions = Pick<ActionBarOptions, 'onSelectAll' | 'onCopy' | 'onImport' | 'onExport'> & {
  /** True when every row in the current result is selected. */
  allRowsSelected?: boolean;
};

function flashCopyRowToolSuccess(btn: HTMLButtonElement): void {
  type Btn = HTMLButtonElement & { _pgCopyFlashT?: ReturnType<typeof setTimeout> };
  const b = btn as Btn;
  if (b._pgCopyFlashT) clearTimeout(b._pgCopyFlashT);
  btn.dataset.pgRowToolFlash = 'copy';
  fillToolbarButtonContent(btn, 'copySuccess', 'Copied');
  b._pgCopyFlashT = setTimeout(() => {
    // The DOM can be gone by now (a torn-down jsdom in tests, a disposed webview).
    if (typeof document === 'undefined') return;
    delete btn.dataset.pgRowToolFlash;
    b._pgCopyFlashT = undefined;
    fillToolbarButtonContent(btn, 'copy', 'Copy');
    applyResultRowToolStyle(btn);
  }, ROW_TOOL_COPY_FEEDBACK_MS);
}

/** All / Copy / Import / Export — used in the results footer (left). */
export function createRowTools(options: RowToolsOptions): HTMLElement {
  const primaryTools = document.createElement('div');
  primaryTools.style.cssText =
    'display:flex;align-items:center;gap:8px;flex-shrink:0;flex-wrap:wrap;';

  const selBtn = document.createElement('button');
  selBtn.type = 'button';
  const allOn = Boolean(options.allRowsSelected);
  fillRowToolButton(selBtn, allOn ? 'checkboxChecked' : 'checkboxEmpty', 'All');
  selBtn.title = 'Select all rows or clear selection';
  selBtn.onclick = () => options.onSelectAll();
  primaryTools.appendChild(selBtn);

  const copyBtn = document.createElement('button');
  copyBtn.type = 'button';
  fillRowToolButton(copyBtn, 'copy', 'Copy');
  copyBtn.title = 'Copy results as CSV';
  copyBtn.onclick = () => {
    options.onCopy();
    flashCopyRowToolSuccess(copyBtn);
  };
  primaryTools.appendChild(copyBtn);

  const importBtn = document.createElement('button');
  importBtn.type = 'button';
  fillRowToolButton(importBtn, 'import', 'Import');
  importBtn.title = 'Import into table';
  importBtn.onclick = () => options.onImport();
  primaryTools.appendChild(importBtn);

  const exportBtn = document.createElement('button');
  exportBtn.type = 'button';
  fillRowToolButton(exportBtn, 'export', 'Export');
  exportBtn.style.position = 'relative';
  exportBtn.onclick = () => options.onExport(exportBtn);
  primaryTools.appendChild(exportBtn);

  return primaryTools;
}

/** Prominent AI control with optional subtle gradient animation (respects reduced motion). */
export function createAiMenuButton(options: AiMenuOptions): HTMLElement {
  ensureAiMenuButtonStyles();

  const wrap = document.createElement('div');
  wrap.className = `pg-ai-menu-btn-wrap ${prefersReducedMotion() ? '' : 'pg-ai-menu-btn--animated'}`;

  const aiBtn = document.createElement('button');
  aiBtn.type = 'button';
  fillToolbarButtonContent(aiBtn, 'sparkles', 'Ask AI');
  const aiIc = aiBtn.querySelector(`.${RESULT_TOOLBAR_ICON_CLASS}`);
  if (aiIc) {
    aiIc.innerHTML = resultToolbarSvg('sparkles', RESULT_TOOLBAR_SPARKLE_PX);
  }
  aiBtn.style.cssText = `
    display:inline-flex;
    align-items:center;
    gap:7px;
    padding:5px 11px;
    font-size:11.5px;
    font-family:var(--vscode-font-family);
    font-weight:500;
    letter-spacing:0.01em;
    cursor:pointer;
    border-radius:7px;
    border:none;
    background:transparent;
    color:var(--vscode-editor-foreground);
    box-shadow:none;
    position:relative;
  `;

  let aiPopover: HTMLElement | null = null;
  const closeAiPopover = () => {
    aiPopover?.remove();
    aiPopover = null;
  };

  aiBtn.onclick = (e) => {
    e.stopPropagation();
    if (aiPopover) {
      closeAiPopover();
      return;
    }
    aiPopover = document.createElement('div');
    aiPopover.style.cssText = `
      position:fixed;
      visibility:hidden;
      background:var(--vscode-menu-background, var(--vscode-editor-background));
      border:1px solid color-mix(in srgb, var(--vscode-menu-border, var(--vscode-widget-border)) 85%, transparent);
      box-shadow:0 8px 24px -6px rgba(0,0,0,0.28), 0 2px 6px rgba(0,0,0,0.12);
      z-index:${EXPORT_MENU_Z_INDEX};
      min-width:184px;
      border-radius:10px;
      padding:5px;
    `;

    const addItem = (label: string, glyph: ResultToolbarGlyph, onClick: () => void) => {
      const item = document.createElement('div');
      item.style.cssText =
        'display:flex;align-items:center;gap:9px;padding:7px 10px;border-radius:6px;cursor:pointer;color:var(--vscode-menu-foreground);font-size:12px;transition:background 0.12s ease;';
      const ic = document.createElement('span');
      ic.className = RESULT_TOOLBAR_ICON_CLASS;
      ic.style.flexShrink = '0';
      ic.style.opacity = '0.92';
      ic.innerHTML = resultToolbarSvg(glyph, 15);
      const tx = document.createElement('span');
      tx.textContent = label;
      tx.style.flex = '1';
      item.appendChild(ic);
      item.appendChild(tx);
      item.onmouseenter = () => {
        item.style.background = 'var(--vscode-menu-selectionBackground)';
        item.style.color = 'var(--vscode-menu-selectionForeground)';
      };
      item.onmouseleave = () => {
        item.style.background = 'transparent';
        item.style.color = 'var(--vscode-menu-foreground)';
      };
      item.onclick = (ev) => {
        ev.stopPropagation();
        onClick();
        closeAiPopover();
      };
      aiPopover!.appendChild(item);
    };

    addItem('Send to Chat', 'menuChat', options.onSendToChat);
    addItem('Analyze data', 'menuChart', options.onAnalyzeWithAI);
    addItem('Optimize query', 'menuBolt', options.onOptimize);

    document.body.appendChild(aiPopover);
    positionExportDropdown(aiPopover, aiBtn, 'below');
    aiPopover.style.visibility = 'visible';

    setTimeout(() => {
      const outsideClick = (ev: MouseEvent) => {
        const t = ev.target as Node;
        if (!aiBtn.contains(t) && !aiPopover?.contains(t)) {
          closeAiPopover();
          document.removeEventListener('click', outsideClick);
        }
      };
      document.addEventListener('click', outsideClick);
    }, 0);
  };

  wrap.appendChild(aiBtn);
  return wrap;
}

export function createActionsMenuButton(options: ActionsMenuOptions): HTMLElement {
  ensureAiMenuButtonStyles();

  const wrap = document.createElement('div');
  wrap.className = 'pg-ai-menu-btn-wrap';

  const actionsBtn = document.createElement('button');
  actionsBtn.type = 'button';
  fillToolbarButtonContent(actionsBtn, 'menuList', 'Actions');
  const ic = actionsBtn.querySelector(`.${RESULT_TOOLBAR_ICON_CLASS}`);
  if (ic) {
    ic.innerHTML = resultToolbarSvg('menuList', RESULT_TOOLBAR_SPARKLE_PX);
  }

  const chev = document.createElement('span');
  chev.className = RESULT_TOOLBAR_ICON_CLASS;
  chev.style.marginLeft = '6px';
  chev.style.opacity = '0.7';
  chev.style.display = 'inline-flex';
  chev.style.alignItems = 'center';
  chev.innerHTML = resultToolbarSvg('chevronDown', 10);
  actionsBtn.appendChild(chev);

  actionsBtn.style.cssText = `
    display:inline-flex;
    align-items:center;
    gap:6px;
    padding:5px 10px 5px 11px;
    font-size:11.5px;
    font-family:var(--vscode-font-family);
    font-weight:500;
    letter-spacing:0.01em;
    cursor:pointer;
    border-radius:7px;
    border:none;
    background:transparent;
    color:var(--vscode-editor-foreground);
    box-shadow:none;
    position:relative;
  `;

  let popover: HTMLElement | null = null;
  const closePopover = () => {
    popover?.remove();
    popover = null;
  };

  actionsBtn.onclick = (e) => {
    e.stopPropagation();
    if (popover) {
      closePopover();
      return;
    }
    popover = document.createElement('div');
    popover.style.cssText = `
      position:fixed;
      visibility:hidden;
      background:var(--vscode-menu-background, var(--vscode-editor-background));
      border:1px solid color-mix(in srgb, var(--vscode-menu-border, var(--vscode-widget-border)) 85%, transparent);
      box-shadow:0 8px 24px -6px rgba(0,0,0,0.28), 0 2px 6px rgba(0,0,0,0.12);
      z-index:${EXPORT_MENU_Z_INDEX};
      min-width:184px;
      border-radius:10px;
      padding:5px;
    `;

    const addItem = (label: string, glyph: ResultToolbarGlyph, onClick: () => void) => {
      const item = document.createElement('div');
      item.style.cssText =
        'display:flex;align-items:center;gap:9px;padding:7px 10px;border-radius:6px;cursor:pointer;color:var(--vscode-menu-foreground);font-size:12px;transition:background 0.12s ease;';
      const icEl = document.createElement('span');
      icEl.className = RESULT_TOOLBAR_ICON_CLASS;
      icEl.style.flexShrink = '0';
      icEl.style.opacity = '0.92';
      icEl.innerHTML = resultToolbarSvg(glyph, 15);
      const tx = document.createElement('span');
      tx.textContent = label;
      tx.style.flex = '1';
      item.appendChild(icEl);
      item.appendChild(tx);
      item.onmouseenter = () => {
        item.style.background = 'var(--vscode-menu-selectionBackground)';
        item.style.color = 'var(--vscode-menu-selectionForeground)';
      };
      item.onmouseleave = () => {
        item.style.background = 'transparent';
        item.style.color = 'var(--vscode-menu-foreground)';
      };
      item.onclick = (ev) => {
        ev.stopPropagation();
        onClick();
        closePopover();
      };
      popover!.appendChild(item);
    };

    if (isProBuild()) {
      addItem('Send to Chat', 'menuChat', options.onSendToChat);
    }
    addItem('Save Query', 'save', options.onSaveQuery);
    addItem('Run for full dataset', 'table', options.onRunFullDataset);
    addItem('Explain analyze', 'explain', options.onExplainAnalyze);

    document.body.appendChild(popover);
    positionExportDropdown(popover, actionsBtn, 'below');
    popover.style.visibility = 'visible';

    setTimeout(() => {
      const outsideClick = (ev: MouseEvent) => {
        const t = ev.target as Node;
        if (!actionsBtn.contains(t) && !popover?.contains(t)) {
          closePopover();
          document.removeEventListener('click', outsideClick);
        }
      };
      document.addEventListener('click', outsideClick);
    }, 0);
  };

  wrap.appendChild(actionsBtn);
  return wrap;
}

/**
 * Row tools + AI only (tests / legacy). Table secondary band uses createAiMenuButton + footer row tools.
 */
export function createActionBar(options: ActionBarOptions): ActionBarParts {
  ensureRendererBrandStyles();
  const container = document.createElement('div');
  container.className = 'nx-actionbar';

  const primaryTools = createRowTools(options);

  const spacer = document.createElement('div');
  spacer.style.cssText = 'flex:1;min-width:12px;';

  const rightGroup = document.createElement('div');
  rightGroup.style.cssText =
    'display:flex;align-items:center;gap:6px;flex-shrink:0;flex-wrap:wrap;';

  rightGroup.appendChild(createAiMenuButton(options));

  container.appendChild(primaryTools);
  container.appendChild(spacer);
  container.appendChild(rightGroup);

  return {
    container,
    primaryTools,
    rightGroup,
  };
}
