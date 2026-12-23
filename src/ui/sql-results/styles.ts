/** Dense panel: flat surfaces, theme colours only (docs/DESIGN_SYSTEM.md). */
export const RESULTS_CSS = `
html, body { height: 100%; margin: 0; padding: 0; overflow: hidden; }
body { font: 12px var(--vscode-font-family); color: var(--vscode-foreground); }
[hidden] { display: none !important; }
#root { display: flex; flex-direction: column; height: 100%; }
button, select { font: inherit; }
button:focus-visible, select:focus-visible, summary:focus-visible { outline: 1px solid var(--vscode-focusBorder); outline-offset: 1px; }

.files, .tabs { display: flex; flex: none; overflow-x: auto; border-bottom: 1px solid var(--vscode-panel-border); }
.tab { display: inline-flex; align-items: center; flex: none; border-bottom: 2px solid transparent; }
.tab--on { border-bottom-color: var(--vscode-panelTitle-activeBorder, var(--vscode-focusBorder)); }
.tab__label, .tab__close { background: none; border: 0; color: var(--vscode-descriptionForeground); cursor: pointer; padding: 4px 2px 4px 10px; }
.tab__close { padding: 4px 8px 4px 2px; }
.tab__close:hover { color: var(--vscode-foreground); }
.tab--on .tab__label { color: var(--vscode-foreground); }
.tab--error .tab__label { color: var(--vscode-errorForeground); }
.tabs__more { padding: 4px 10px; color: var(--vscode-descriptionForeground); white-space: nowrap; }

.head { display: flex; flex: none; flex-wrap: wrap; align-items: center; gap: 6px; padding: 5px 10px; border-bottom: 1px solid var(--vscode-panel-border); border-left: 3px solid transparent; }
.env--production { border-left-color: var(--vscode-errorForeground); }
.env--staging { border-left-color: var(--vscode-editorWarning-foreground); }
.env--development { border-left-color: var(--vscode-charts-blue); }
.btn { background: var(--vscode-button-secondaryBackground); color: var(--vscode-button-secondaryForeground); border: 1px solid var(--vscode-button-border, transparent); border-radius: 2px; padding: 2px 9px; cursor: pointer; }
.btn:hover { background: var(--vscode-button-secondaryHoverBackground); }
.btn--primary { background: var(--vscode-button-background); color: var(--vscode-button-foreground); }
.btn--primary:hover { background: var(--vscode-button-hoverBackground); }
select.btn { background: var(--vscode-dropdown-background); color: var(--vscode-dropdown-foreground); border-color: var(--vscode-dropdown-border, transparent); }
.status { color: var(--vscode-descriptionForeground); }
.status--failed, .status--lost { color: var(--vscode-errorForeground); }
.tx { display: inline-flex; align-items: center; gap: 6px; padding-left: 8px; border-left: 1px solid var(--vscode-panel-border); }
.tx__label { color: var(--vscode-editorWarning-foreground); font-weight: 600; }
.where { display: inline-flex; align-items: center; gap: 6px; margin-left: auto; min-width: 0; }
.where__name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.badge { padding: 0 6px; border: 1px solid currentColor; border-radius: 8px; font-size: 10px; text-transform: uppercase; }
.env--production .badge:not(.badge--read) { color: var(--vscode-errorForeground); }
.env--staging .badge:not(.badge--read) { color: var(--vscode-editorWarning-foreground); }

.body { flex: 1; min-height: 0; }
.result { display: flex; flex-direction: column; height: 100%; overflow: auto; }
.bar { display: flex; flex: none; align-items: center; gap: 8px; padding: 4px 10px; }
.bar__stats { white-space: nowrap; font-variant-numeric: tabular-nums; }
.bar__query { padding: 0; background: none; flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--vscode-descriptionForeground); font-family: var(--vscode-editor-font-family); }
.grid { display: flex; flex: 1; flex-direction: column; min-height: 120px; }
.message { margin: 0; padding: 8px 12px; white-space: pre-wrap; user-select: text; }
.plan, .error__text { font-family: var(--vscode-editor-font-family); }
.plan { white-space: pre; }
.notices { flex: none; padding: 2px 10px; }
.error { display: block; margin: 8px 10px; padding: 10px 12px; }
.error__text { margin: 0 0 6px; white-space: pre-wrap; color: var(--vscode-errorForeground); user-select: text; }
.error__more { margin: 0 0 6px; user-select: text; }
.empty { padding: 20px; text-align: center; color: var(--vscode-descriptionForeground); }
`;
