/**
 * CellEditors.ts
 * Type-aware inline cell editor factory for NexQL's data grid.
 * All editors run in the notebook webview (no VS Code API access).
 */

export interface CellEditorOptions {
  columnName: string;
  columnType: string;          // PostgreSQL type name e.g. 'int4', 'timestamptz', '_text'
  currentValue: any;
  isNullable?: boolean;
  onSave: (newValue: any) => void;
  onCancel: () => void;
  onFkLookup?: (searchText: string, callback: (rows: any[], columns: string[]) => void) => void;
  isFkColumn?: boolean;
  /** Ignored — kept for interface compat; inline editor finds its own mount point. */
  modalMount?: HTMLElement;
  /** The table cell element — used to locate the output container for inline editor injection. */
  anchorEl?: HTMLElement;
  /** Mount bottom-docked panels after this node (e.g. table scroll area). */
  dockParent?: HTMLElement;
  dockAfter?: HTMLElement;
  /** Highlight this row while an editor popover is open. */
  editingRowEl?: HTMLTableRowElement | null;
  /**
   * Hand the value to a real VS Code editor tab (virtual document). When omitted
   * (tests, standalone exports) the in-output popover is always used.
   */
  onOpenInEditor?: (request: ExternalEditRequest) => void;
}

export type ExternalEditFormat = 'json' | 'xml' | 'html' | 'text';

export interface ExternalEditRequest {
  content: string;
  format: ExternalEditFormat;
}

/** Longest single-line value that is edited directly in the grid cell. */
export const INLINE_TEXT_MAX_CHARS = 120;
/** Largest value edited in the in-output popover; bigger values go to an editor tab. */
export const POPOVER_MAX_BYTES = 10 * 1024;

export type TextEditDepth = 'inline' | 'popover' | 'editor-tab';

export type EditorType =
  | 'number'
  | 'boolean'
  | 'date'
  | 'time'
  | 'datetime'
  | 'json'
  | 'array'
  | 'fk'
  | 'longtext';

/** First token of a pg typname, before `(…)`, for matching `numeric(12,4)` etc. */
function pgTypeHead(columnType: string): string {
  const t = columnType.trim().toLowerCase();
  if (t.startsWith('double precision')) {
    return 'double precision';
  }
  const paren = t.indexOf('(');
  const base = (paren >= 0 ? t.slice(0, paren) : t).trim();
  return base.split(/\s+/)[0] ?? base;
}

function isPgNumericFamily(columnType: string): boolean {
  const t = columnType.trim().toLowerCase();
  if (t.startsWith('double precision')) {
    return true;
  }
  const head = pgTypeHead(columnType);
  return [
    'int2',
    'int4',
    'int8',
    'float4',
    'float8',
    'numeric',
    'decimal',
    'smallint',
    'integer',
    'bigint',
    'real',
    'serial',
    'bigserial',
    'smallserial',
  ].includes(head);
}

/** String for inline inputs — never use String(object) (yields "[object Object]"). */
function cellValueToEditString(val: any): string {
  if (val === null || val === undefined) return '';
  // node-pg bytea → Buffer; JSON round-trip uses { type: "Buffer", data: [...] }
  if (typeof val === 'object' && val !== null && (val as { type?: string }).type === 'Buffer' && Array.isArray((val as { data?: number[] }).data)) {
    const bytes = new Uint8Array((val as { data: number[] }).data);
    return '\\x' + Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  }
  if (typeof Buffer !== 'undefined' && Buffer.isBuffer(val)) {
    return '\\x' + (val as Buffer).toString('hex');
  }
  if (typeof val === 'object' && !(val instanceof Date)) {
    try {
      return JSON.stringify(val);
    } catch {
      return String(val);
    }
  }
  return String(val);
}

/**
 * node-pg parses json/jsonb to JS objects; if OID mapping is missing or legacy "string" slipped through,
 * still open the JSON editor when the cell value is structured data.
 */
function coercedColumnTypeForEditor(columnType: string, currentValue: any): string {
  const t = (columnType || '').trim().toLowerCase();
  if (t === '' || t === 'string') {
    if (currentValue !== null && typeof currentValue === 'object' && !(currentValue instanceof Date)) {
      return 'jsonb';
    }
  }
  return columnType;
}

/**
 * Determine editor type from PostgreSQL type string
 */
export function getEditorType(columnType: string, currentValue: any): EditorType {
  columnType = coercedColumnTypeForEditor(columnType, currentValue);
  const type = (columnType || '').toLowerCase();

  // Array types start with underscore in pg OID naming
  if (type.startsWith('_') || type === 'array') { return 'array'; }

  // Boolean
  if (type === 'bool' || type === 'boolean') {
    return 'boolean';
  }

  // Numeric scalars — single-line editor, row height unchanged
  if (isPgNumericFamily(columnType)) {
    return 'number';
  }

  // Date/time — native inputs, compact row
  if (type === 'date') {
    return 'date';
  }
  if (
    type === 'time' ||
    type === 'timetz' ||
    type === 'time without time zone' ||
    type === 'time with time zone'
  ) {
    return 'time';
  }
  if (
    type === 'timestamp' ||
    type === 'timestamptz' ||
    type === 'timestamp without time zone' ||
    type === 'timestamp with time zone'
  ) {
    return 'datetime';
  }

  // JSON
  if (type === 'json' || type === 'jsonb') {
    return 'json';
  }

  // varchar, text, bytea, uuid, strings, enums, OID labels, ranges, geometry, …
  // → bottom-docked editor so notebook iframe rows are not stretched
  return 'longtext';
}

function utf8Length(text: string): number {
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(text).length;
  }
  return text.length;
}

/** Pretty-printed text shown when editing a json/jsonb value. */
export function formatJsonForEdit(value: any): string {
  try {
    const parsed = typeof value === 'string' ? JSON.parse(value) : value;
    return JSON.stringify(parsed, null, 2) ?? '';
  } catch {
    return value != null ? cellValueToEditString(value) : '';
  }
}

/**
 * Pick how deep the edit surface goes for a text-like or JSON value:
 *   inline      short single-line text, edited in the cell like numbers
 *   popover     longer / multi-line text and JSON, an overlay inside the output
 *   editor-tab  values past POPOVER_MAX_BYTES (only when a tab can be opened)
 */
export function getTextEditDepth(
  columnType: string,
  currentValue: any,
  canOpenInEditor: boolean = false,
): TextEditDepth {
  const editorType = getEditorType(columnType, currentValue);
  const isJson = editorType === 'json';
  const content = isJson ? formatJsonForEdit(currentValue) : cellValueToEditString(currentValue);

  if (canOpenInEditor && utf8Length(content) > POPOVER_MAX_BYTES) {
    return 'editor-tab';
  }
  if (isJson) {
    return 'popover';
  }
  if (content.length > INLINE_TEXT_MAX_CHARS || /[\r\n]/.test(content)) {
    return 'popover';
  }
  return 'inline';
}

/**
 * Main factory function: creates the appropriate editor element
 * and returns it ready to be injected into the cell.
 */
export function createCellEditor(options: CellEditorOptions): HTMLElement {
  const { columnType, currentValue, isFkColumn, onFkLookup } = options;

  if (isFkColumn && onFkLookup) {
    return createFkEditor(options);
  }

  const editorType = getEditorType(columnType, currentValue);

  switch (editorType) {
    case 'boolean':  return createBooleanEditor(options);
    case 'number':   return createNumberEditor(options);
    case 'date':     return createDateEditor(options);
    case 'time':     return createTimeEditor(options);
    case 'datetime': return createDateTimeEditor(options);
    case 'json':     return createJsonEditor(options);
    case 'array':    return createArrayEditor(options);
    case 'longtext': return createLongTextEditor(options);
    default:         return createLongTextEditor(options);
  }
}

// ─── Shared utilities ───────────────────────────────────────────────

function applyEditorBaseStyle(el: HTMLElement) {
  el.style.cssText = `
    background: var(--vscode-input-background, #1e1e1e);
    color: var(--vscode-input-foreground, #cccccc);
    border: 1px solid var(--vscode-focusBorder, #007acc);
    border-radius: 2px;
    padding: 2px 4px;
    font-family: inherit;
    font-size: inherit;
    outline: none;
    box-sizing: border-box;
    width: 100%;
  `;
}

function handleKeydown(e: KeyboardEvent, onSave: () => void, onCancel: () => void) {
  if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); onSave(); }
  if (e.key === 'Escape') { e.preventDefault(); onCancel(); }
}

// ─── Boolean ────────────────────────────────────────────────────────

function createBooleanEditor(opts: CellEditorOptions): HTMLElement {
  const wrapper = document.createElement('div');
  wrapper.style.cssText = 'display:flex;align-items:center;gap:6px;padding:2px 4px;';

  const checkbox = document.createElement('input');
  checkbox.type = 'checkbox';
  checkbox.checked = Boolean(opts.currentValue);
  checkbox.style.cursor = 'pointer';

  const label = document.createElement('label');
  label.textContent = checkbox.checked ? 'true' : 'false';
  label.style.cssText = 'font-size:11px;color:var(--vscode-descriptionForeground);';

  checkbox.addEventListener('change', () => {
    label.textContent = checkbox.checked ? 'true' : 'false';
  });

  checkbox.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { opts.onSave(checkbox.checked); }
    if (e.key === 'Escape') { opts.onCancel(); }
  });

  checkbox.addEventListener('blur', () => opts.onSave(checkbox.checked));

  wrapper.appendChild(checkbox);
  wrapper.appendChild(label);
  setTimeout(() => checkbox.focus(), 0);
  return wrapper;
}

// ─── Number ─────────────────────────────────────────────────────────

function createNumberEditor(opts: CellEditorOptions): HTMLElement {
  const input = document.createElement('input');
  input.type = 'number';
  input.value = opts.currentValue !== null && opts.currentValue !== undefined
    ? String(opts.currentValue) : '';
  applyEditorBaseStyle(input);
  input.style.minWidth = '80px';

  const save = () => {
    const v = input.value.trim();
    opts.onSave(v === '' ? null : Number(v));
  };

  input.addEventListener('keydown', (e) => handleKeydown(e, save, opts.onCancel));
  input.addEventListener('blur', save);
  setTimeout(() => { input.focus(); input.select(); }, 0);
  return input;
}

// ─── Long Text (bottom-docked panel) ─────────────────────────────────

function modalPlainEditorTitle(opts: CellEditorOptions): string {
  const t = (opts.columnType || '').trim();
  if (!t) {
    return opts.columnName;
  }
  return `${opts.columnName} (${t})`;
}

function externalFormatFor(opts: CellEditorOptions, content: string): ExternalEditFormat {
  const format = getFormatType(opts.columnType, content);
  return format ?? 'text';
}

function createLongTextEditor(opts: CellEditorOptions): HTMLElement {
  const content = opts.currentValue != null ? cellValueToEditString(opts.currentValue) : '';
  const depth = getTextEditDepth(opts.columnType, opts.currentValue, !!opts.onOpenInEditor);

  if (depth === 'inline') {
    return createInlineTextEditor(opts, content);
  }
  if (depth === 'editor-tab' && opts.onOpenInEditor) {
    return openInEditorTab(opts, content, externalFormatFor(opts, content));
  }
  return createPopoverTextEditor(opts, content);
}

function createPopoverTextEditor(opts: CellEditorOptions, content: string): HTMLElement {
  return createModalEditor({
    title: modalPlainEditorTitle(opts),
    initialContent: content,
    isCode: false,
    validate: () => null,
    onSave: opts.onSave,
    onCancel: opts.onCancel,
    modalMount: opts.modalMount,
    anchorEl: opts.anchorEl,
    dockParent: opts.dockParent,
    dockAfter: opts.dockAfter,
    editingRowEl: opts.editingRowEl,
    columnName: opts.columnName,
    columnType: opts.columnType,
    onOpenInEditor: opts.onOpenInEditor,
  });
}

/**
 * Tier 1: single-line text edited in the cell itself, exactly like numbers.
 * Enter saves, Escape cancels, an unchanged value is a no-op (so NULL stays NULL),
 * and the expand button (or Shift+Enter) promotes the value to the popover.
 */
function createInlineTextEditor(opts: CellEditorOptions, content: string): HTMLElement {
  const wrapper = document.createElement('div');
  wrapper.style.cssText = 'display:flex;align-items:center;gap:4px;width:100%;';

  const input = document.createElement('input');
  input.type = 'text';
  input.value = content;
  applyEditorBaseStyle(input);
  input.style.minWidth = '120px';
  input.style.flex = '1';
  if (opts.currentValue === null || opts.currentValue === undefined) {
    input.placeholder = 'NULL';
  }

  const expandBtn = document.createElement('button');
  expandBtn.type = 'button';
  expandBtn.textContent = '⤢';
  expandBtn.title = 'Expand editor (Shift+Enter)';
  expandBtn.setAttribute('aria-label', 'Expand editor');
  expandBtn.style.cssText = `
    flex-shrink:0;background:none;border:1px solid var(--vscode-widget-border,#555);
    color:var(--vscode-descriptionForeground);border-radius:2px;cursor:pointer;
    font-size:12px;line-height:1;padding:3px 5px;
  `;

  let settled = false;
  const finish = (fn: () => void) => {
    if (settled) { return; }
    settled = true;
    fn();
  };

  const save = () => finish(() => {
    if (input.value === content) { opts.onCancel(); return; }
    opts.onSave(input.value);
  });

  const expand = () => finish(() => {
    const popover = createPopoverTextEditor(
      { ...opts, onSave: opts.onSave, onCancel: opts.onCancel },
      input.value,
    );
    wrapper.replaceChildren(popover);
  });

  input.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Enter' && e.shiftKey) { e.preventDefault(); expand(); return; }
    if (e.key === 'Enter') { e.preventDefault(); save(); return; }
    if (e.key === 'Escape') { e.preventDefault(); finish(() => opts.onCancel()); }
  });
  input.addEventListener('blur', save);
  // mousedown (not click) so the input's blur-save does not win the race.
  expandBtn.addEventListener('mousedown', (e) => { e.preventDefault(); expand(); });

  wrapper.appendChild(input);
  wrapper.appendChild(expandBtn);
  setTimeout(() => { input.focus(); input.select(); }, 0);
  return wrapper;
}

/** Tier 3 from the cell: hand the value to a VS Code editor tab, leave the cell untouched. */
function openInEditorTab(
  opts: CellEditorOptions,
  content: string,
  format: ExternalEditFormat,
): HTMLElement {
  const placeholder = createDockedCellIndicator(
    opts.columnName,
    `Opening ${opts.columnName} in an editor tab`,
  );
  // Defer: TableRenderer appends this element to the cell after we return.
  setTimeout(() => {
    opts.onOpenInEditor?.({ content, format });
    opts.onCancel();
  }, 0);
  return placeholder;
}

// ─── Date / Time / DateTime Custom NexQL Popover Picker ──────────────

const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];
const WEEKDAYS = ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'];

function pad2(n: number): string {
  return String(Math.max(0, Math.floor(n))).padStart(2, '0');
}

function parseInitialTemporal(
  raw: any,
  mode: 'date' | 'time' | 'datetime',
): { year: number; month: number; day: number; hour: number; minute: number; second: number; hasDate: boolean; hasTime: boolean } {
  const now = new Date();
  let year = now.getFullYear();
  let month = now.getMonth();
  let day = now.getDate();
  let hour = 0;
  let minute = 0;
  let second = 0;
  let hasDate = false;
  let hasTime = false;

  if (raw !== null && raw !== undefined && String(raw).trim() !== '') {
    const str = String(raw).trim();
    const dateMatch = str.match(/(\d{4})-(\d{2})-(\d{2})/);
    if (dateMatch) {
      year = parseInt(dateMatch[1], 10);
      month = Math.max(0, Math.min(11, parseInt(dateMatch[2], 10) - 1));
      day = Math.max(1, Math.min(31, parseInt(dateMatch[3], 10)));
      hasDate = true;
    }
    const timeMatch = str.match(/(?:[T\s]|^)(\d{1,2}):(\d{2})(?::(\d{2}))?/);
    if (timeMatch) {
      hour = Math.max(0, Math.min(23, parseInt(timeMatch[1], 10)));
      minute = Math.max(0, Math.min(59, parseInt(timeMatch[2], 10)));
      second = timeMatch[3] ? Math.max(0, Math.min(59, parseInt(timeMatch[3], 10))) : 0;
      hasTime = true;
    }
    if (!hasDate && mode !== 'time') {
      const d = new Date(str);
      if (!isNaN(d.getTime())) {
        year = d.getFullYear();
        month = d.getMonth();
        day = d.getDate();
        hour = d.getHours();
        minute = d.getMinutes();
        second = d.getSeconds();
        hasDate = true;
        hasTime = true;
      }
    }
  }
  return { year, month, day, hour, minute, second, hasDate, hasTime };
}

function createTemporalPopoverEditor(opts: CellEditorOptions, mode: 'date' | 'time' | 'datetime'): HTMLElement {
  const columnLabel = opts.columnName || mode;
  const placeholder = createDockedCellIndicator(columnLabel, `${columnLabel} (${opts.columnType || mode})`);

  const parsed = parseInitialTemporal(opts.currentValue, mode);
  let selYear = parsed.year;
  let selMonth = parsed.month;
  let selDay = parsed.day;
  let viewYear = parsed.year;
  let viewMonth = parsed.month;
  let selHour = parsed.hour;
  let selMinute = parsed.minute;
  let selSecond = parsed.second;

  const formatCurrent = (): string => {
    const dStr = `${String(selYear).padStart(4, '0')}-${pad2(selMonth + 1)}-${pad2(selDay)}`;
    const tStr = `${pad2(selHour)}:${pad2(selMinute)}:${pad2(selSecond)}`;
    if (mode === 'date') return dStr;
    if (mode === 'time') return tStr;
    return `${dStr} ${tStr}`;
  };

  applyEditingRowHighlight(opts.editingRowEl ?? null, true);
  applyDockedAnchorCellStyle(opts.anchorEl, true);

  const ac = new AbortController();
  const { signal } = ac;
  let hostCtl: ReturnType<typeof preparePopoverHost> | null = null;
  let closed = false;

  const popoverWidth = mode === 'time' ? 248 : 284;
  const wrapper = document.createElement('div');
  wrapper.setAttribute('data-inline-editor', 'true');
  wrapper.setAttribute('role', 'dialog');
  wrapper.setAttribute('aria-label', `Edit ${columnLabel}`);
  wrapper.style.cssText = `
    position:absolute;
    left:8px;
    top:8px;
    z-index:50;
    width:${popoverWidth}px;
    max-width:calc(100% - 16px);
    box-sizing:border-box;
    padding:12px 14px;
    background:var(--vscode-editor-background);
    border:1px solid color-mix(in srgb, var(--vscode-widget-border) 88%, transparent);
    border-radius:12px;
    box-shadow:0 16px 40px -10px rgba(0,0,0,0.32), 0 4px 12px rgba(0,0,0,0.12);
    display:flex;
    flex-direction:column;
    gap:10px;
    font-family:var(--vscode-font-family);
    color:var(--vscode-editor-foreground);
  `;

  const caret = document.createElement('div');
  caret.setAttribute('aria-hidden', 'true');
  caret.style.cssText = `
    position:absolute;width:10px;height:10px;box-sizing:border-box;
    background:var(--vscode-editor-background);
    border:1px solid color-mix(in srgb, var(--vscode-widget-border) 88%, transparent);
    pointer-events:none;
  `;
  wrapper.appendChild(caret);

  const teardown = () => {
    if (closed) return;
    closed = true;
    ac.abort();
    wrapper.remove();
    hostCtl?.restore();
    applyEditingRowHighlight(opts.editingRowEl ?? null, false);
    applyDockedAnchorCellStyle(opts.anchorEl, false);
  };

  // ── Header ──
  const header = document.createElement('div');
  header.style.cssText = 'display:flex;align-items:center;gap:6px;';
  const titleEl = document.createElement('span');
  titleEl.textContent = columnLabel;
  titleEl.style.cssText = 'font-family:var(--vscode-editor-font-family,monospace);font-size:12px;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;';
  const typePill = document.createElement('span');
  typePill.textContent = opts.columnType || mode;
  typePill.style.cssText = `
    font-family:var(--vscode-editor-font-family,monospace);
    font-size:10px;
    padding:1px 6px;
    border-radius:999px;
    color:var(--vscode-descriptionForeground);
    background:color-mix(in srgb, var(--vscode-editor-foreground) 6%, transparent);
    border:1px solid color-mix(in srgb, var(--vscode-widget-border) 65%, transparent);
    flex-shrink:0;
  `;
  header.appendChild(titleEl);
  header.appendChild(typePill);
  wrapper.appendChild(header);

  // ── Direct ISO input ──
  const isoInput = document.createElement('input');
  isoInput.type = 'text';
  isoInput.value = (parsed.hasDate || parsed.hasTime) ? formatCurrent() : '';
  isoInput.placeholder = mode === 'date' ? 'YYYY-MM-DD' : (mode === 'time' ? 'HH:MM:SS' : 'YYYY-MM-DD HH:MM:SS');
  isoInput.spellcheck = false;
  isoInput.style.cssText = `
    width:100%;
    box-sizing:border-box;
    padding:6px 10px;
    border-radius:8px;
    border:1px solid color-mix(in srgb, var(--vscode-widget-border) 82%, transparent);
    background:var(--vscode-input-background, var(--vscode-editor-background));
    color:var(--vscode-input-foreground, var(--vscode-editor-foreground));
    font-family:var(--vscode-editor-font-family,monospace);
    font-size:12px;
    outline:none;
  `;
  isoInput.addEventListener('focus', () => {
    isoInput.style.borderColor = 'var(--vscode-focusBorder)';
    isoInput.style.boxShadow = '0 0 0 2px color-mix(in srgb, var(--vscode-focusBorder) 18%, transparent)';
  });
  isoInput.addEventListener('blur', () => {
    isoInput.style.borderColor = 'color-mix(in srgb, var(--vscode-widget-border) 82%, transparent)';
    isoInput.style.boxShadow = 'none';
  });
  wrapper.appendChild(isoInput);

  // ── Calendar section (date & datetime) ──
  let renderDays: (() => void) | null = null;
  let monthSel: HTMLSelectElement | null = null;
  let yearSel: HTMLSelectElement | null = null;

  if (mode === 'date' || mode === 'datetime') {
    const calNav = document.createElement('div');
    calNav.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:6px;';

    const navBtnCss = `
      width:26px;height:26px;display:inline-flex;align-items:center;justify-content:center;
      border-radius:7px;border:1px solid color-mix(in srgb, var(--vscode-widget-border) 75%, transparent);
      background:transparent;color:var(--vscode-editor-foreground);cursor:pointer;font-size:13px;padding:0;
    `;
    const prevBtn = document.createElement('button');
    prevBtn.type = 'button';
    prevBtn.textContent = '‹';
    prevBtn.setAttribute('aria-label', 'Previous month');
    prevBtn.style.cssText = navBtnCss;

    const nextBtn = document.createElement('button');
    nextBtn.type = 'button';
    nextBtn.textContent = '›';
    nextBtn.setAttribute('aria-label', 'Next month');
    nextBtn.style.cssText = navBtnCss;

    const selectCss = `
      padding:3px 6px;border-radius:6px;border:1px solid color-mix(in srgb, var(--vscode-widget-border) 72%, transparent);
      background:var(--vscode-input-background, var(--vscode-editor-background));
      color:var(--vscode-editor-foreground);font-size:11.5px;font-weight:600;cursor:pointer;outline:none;
    `;
    monthSel = document.createElement('select');
    monthSel.setAttribute('aria-label', 'Month');
    monthSel.style.cssText = selectCss + 'flex:1;';
    MONTH_NAMES.forEach((name, idx) => {
      const o = document.createElement('option');
      o.value = String(idx);
      o.textContent = name;
      monthSel!.appendChild(o);
    });

    yearSel = document.createElement('select');
    yearSel.setAttribute('aria-label', 'Year');
    yearSel.style.cssText = selectCss + 'width:70px;font-family:var(--vscode-editor-font-family,monospace);';
    const baseYear = new Date().getFullYear();
    const minY = Math.min(baseYear - 80, selYear - 10);
    const maxY = Math.max(baseYear + 20, selYear + 10);
    for (let y = minY; y <= maxY; y++) {
      const o = document.createElement('option');
      o.value = String(y);
      o.textContent = String(y);
      yearSel.appendChild(o);
    }

    const midWrap = document.createElement('div');
    midWrap.style.cssText = 'display:flex;align-items:center;gap:4px;flex:1;';
    midWrap.appendChild(monthSel);
    midWrap.appendChild(yearSel);

    calNav.appendChild(prevBtn);
    calNav.appendChild(midWrap);
    calNav.appendChild(nextBtn);
    wrapper.appendChild(calNav);

    const grid = document.createElement('div');
    grid.style.cssText = 'display:grid;grid-template-columns:repeat(7, 1fr);gap:2px;text-align:center;';

    WEEKDAYS.forEach((wd) => {
      const cell = document.createElement('div');
      cell.textContent = wd;
      cell.style.cssText = 'font-family:var(--vscode-editor-font-family,monospace);font-size:10px;font-weight:500;color:var(--vscode-descriptionForeground);padding:3px 0;';
      grid.appendChild(cell);
    });

    const daysContainer = document.createElement('div');
    daysContainer.style.cssText = 'display:contents;';
    grid.appendChild(daysContainer);
    wrapper.appendChild(grid);

    const today = new Date();
    const todayY = today.getFullYear();
    const todayM = today.getMonth();
    const todayD = today.getDate();

    renderDays = () => {
      if (monthSel) monthSel.value = String(viewMonth);
      if (yearSel) yearSel.value = String(viewYear);
      daysContainer.innerHTML = '';

      const firstDow = new Date(viewYear, viewMonth, 1).getDay();
      const daysInMonth = new Date(viewYear, viewMonth + 1, 0).getDate();
      const prevMonthDays = new Date(viewYear, viewMonth, 0).getDate();

      for (let i = 0; i < 42; i++) {
        let dYear = viewYear;
        let dMonth = viewMonth;
        let dNum: number;
        let isOutside = false;

        if (i < firstDow) {
          dNum = prevMonthDays - firstDow + 1 + i;
          dMonth = viewMonth - 1;
          if (dMonth < 0) { dMonth = 11; dYear -= 1; }
          isOutside = true;
        } else if (i >= firstDow + daysInMonth) {
          dNum = i - firstDow - daysInMonth + 1;
          dMonth = viewMonth + 1;
          if (dMonth > 11) { dMonth = 0; dYear += 1; }
          isOutside = true;
        } else {
          dNum = i - firstDow + 1;
        }

        const isSelected = dYear === selYear && dMonth === selMonth && dNum === selDay;
        const isToday = dYear === todayY && dMonth === todayM && dNum === todayD;

        const btn = document.createElement('button');
        btn.type = 'button';
        btn.textContent = String(dNum);
        btn.style.cssText = `
          height:28px;
          border-radius:7px;
          border:1px solid ${isToday && !isSelected ? 'color-mix(in srgb, var(--vscode-focusBorder) 65%, transparent)' : 'transparent'};
          background:${isSelected ? 'var(--vscode-button-background)' : 'transparent'};
          color:${isSelected ? 'var(--vscode-button-foreground)' : (isOutside ? 'color-mix(in srgb, var(--vscode-descriptionForeground) 50%, transparent)' : 'var(--vscode-editor-foreground)')};
          font-family:var(--vscode-editor-font-family,monospace);
          font-size:11.5px;
          font-weight:${isSelected || isToday ? '600' : '400'};
          cursor:pointer;
          padding:0;
          transition:background 0.12s ease;
        `;
        if (!isSelected) {
          btn.addEventListener('mouseenter', () => {
            btn.style.background = 'color-mix(in srgb, var(--vscode-editor-foreground) 8%, transparent)';
          });
          btn.addEventListener('mouseleave', () => {
            btn.style.background = 'transparent';
          });
        }
        btn.addEventListener('click', () => {
          selYear = dYear;
          selMonth = dMonth;
          selDay = dNum;
          viewYear = dYear;
          viewMonth = dMonth;
          isoInput.value = formatCurrent();
          renderDays?.();
        });
        daysContainer.appendChild(btn);
      }
    };

    prevBtn.addEventListener('click', () => {
      viewMonth -= 1;
      if (viewMonth < 0) { viewMonth = 11; viewYear -= 1; }
      renderDays?.();
    });
    nextBtn.addEventListener('click', () => {
      viewMonth += 1;
      if (viewMonth > 11) { viewMonth = 0; viewYear += 1; }
      renderDays?.();
    });
    monthSel.addEventListener('change', () => {
      viewMonth = parseInt(monthSel!.value, 10);
      renderDays?.();
    });
    yearSel.addEventListener('change', () => {
      viewYear = parseInt(yearSel!.value, 10);
      renderDays?.();
    });

    renderDays();
  }

  // ── Time section (time & datetime) ──
  let syncTimeInputs: (() => void) | null = null;
  if (mode === 'time' || mode === 'datetime') {
    const timeWrap = document.createElement('div');
    timeWrap.style.cssText = `
      display:flex;flex-direction:column;gap:8px;
      ${mode === 'datetime' ? 'padding-top:8px;border-top:1px solid color-mix(in srgb, var(--vscode-widget-border) 55%, transparent);' : ''}
    `;

    const segRow = document.createElement('div');
    segRow.style.cssText = 'display:flex;align-items:center;justify-content:center;gap:6px;';

    const makeNumBox = (label: string, max: number, getVal: () => number, setVal: (v: number) => void) => {
      const col = document.createElement('div');
      col.style.cssText = 'display:flex;flex-direction:column;align-items:center;gap:3px;flex:1;';
      const lbl = document.createElement('span');
      lbl.textContent = label;
      lbl.style.cssText = 'font-family:var(--vscode-editor-font-family,monospace);font-size:9.5px;letter-spacing:0.08em;text-transform:uppercase;color:var(--vscode-descriptionForeground);';
      const inp = document.createElement('input');
      inp.type = 'number';
      inp.min = '0';
      inp.max = String(max);
      inp.value = pad2(getVal());
      inp.setAttribute('aria-label', label);
      inp.style.cssText = `
        width:100%;box-sizing:border-box;text-align:center;padding:5px 4px;border-radius:7px;
        border:1px solid color-mix(in srgb, var(--vscode-widget-border) 82%, transparent);
        background:var(--vscode-input-background, var(--vscode-editor-background));
        color:var(--vscode-input-foreground, var(--vscode-editor-foreground));
        font-family:var(--vscode-editor-font-family,monospace);font-size:12.5px;font-weight:600;outline:none;
      `;
      inp.addEventListener('input', () => {
        const n = parseInt(inp.value, 10);
        if (!isNaN(n)) {
          setVal(Math.max(0, Math.min(max, n)));
          isoInput.value = formatCurrent();
        }
      });
      inp.addEventListener('blur', () => { inp.value = pad2(getVal()); });
      col.appendChild(lbl);
      col.appendChild(inp);
      return { col, inp };
    };

    const hBox = makeNumBox('HH', 23, () => selHour, (v) => { selHour = v; });
    const mBox = makeNumBox('MM', 59, () => selMinute, (v) => { selMinute = v; });
    const sBox = makeNumBox('SS', 59, () => selSecond, (v) => { selSecond = v; });
    const colon = () => {
      const c = document.createElement('span');
      c.textContent = ':';
      c.style.cssText = 'font-family:var(--vscode-editor-font-family,monospace);font-weight:600;margin-top:14px;color:var(--vscode-descriptionForeground);';
      return c;
    };

    segRow.appendChild(hBox.col);
    segRow.appendChild(colon());
    segRow.appendChild(mBox.col);
    segRow.appendChild(colon());
    segRow.appendChild(sBox.col);
    timeWrap.appendChild(segRow);

    syncTimeInputs = () => {
      hBox.inp.value = pad2(selHour);
      mBox.inp.value = pad2(selMinute);
      sBox.inp.value = pad2(selSecond);
    };

    wrapper.appendChild(timeWrap);
  }

  // Sync manual ISO typing back into calendar/time widgets
  isoInput.addEventListener('input', () => {
    const p = parseInitialTemporal(isoInput.value, mode);
    if (p.hasDate) {
      selYear = p.year; selMonth = p.month; selDay = p.day;
      viewYear = p.year; viewMonth = p.month;
      renderDays?.();
    }
    if (p.hasTime) {
      selHour = p.hour; selMinute = p.minute; selSecond = p.second;
      syncTimeInputs?.();
    }
  });

  // ── Footer ──
  const footer = document.createElement('div');
  footer.style.cssText = `
    display:flex;align-items:center;gap:6px;padding-top:8px;
    border-top:1px solid color-mix(in srgb, var(--vscode-widget-border) 55%, transparent);
  `;

  const linkBtnCss = `
    background:transparent;border:none;padding:4px 6px;border-radius:6px;cursor:pointer;
    font-size:11.5px;font-weight:500;font-family:var(--vscode-font-family);
    color:var(--vscode-textLink-foreground, var(--vscode-focusBorder));
  `;

  const todayBtn = document.createElement('button');
  todayBtn.type = 'button';
  todayBtn.textContent = mode === 'date' ? 'Today' : 'Now';
  todayBtn.style.cssText = linkBtnCss;
  todayBtn.addEventListener('click', () => {
    const now = new Date();
    selYear = now.getFullYear(); selMonth = now.getMonth(); selDay = now.getDate();
    viewYear = selYear; viewMonth = selMonth;
    selHour = now.getHours(); selMinute = now.getMinutes(); selSecond = now.getSeconds();
    isoInput.value = formatCurrent();
    renderDays?.();
    syncTimeInputs?.();
  });

  const clearBtn = document.createElement('button');
  clearBtn.type = 'button';
  clearBtn.textContent = 'Clear';
  clearBtn.style.cssText = linkBtnCss + 'color:var(--vscode-descriptionForeground);';
  clearBtn.addEventListener('click', () => {
    teardown();
    opts.onSave(null);
  });

  const cancelBtn = document.createElement('button');
  cancelBtn.type = 'button';
  cancelBtn.textContent = 'Cancel';
  cancelBtn.style.cssText = `
    margin-left:auto;background:transparent;
    border:1px solid color-mix(in srgb, var(--vscode-widget-border) 82%, transparent);
    color:var(--vscode-editor-foreground);border-radius:7px;padding:4px 10px;
    cursor:pointer;font-size:11.5px;font-weight:500;font-family:var(--vscode-font-family);
  `;

  const saveBtn = document.createElement('button');
  saveBtn.type = 'button';
  saveBtn.textContent = 'Save';
  saveBtn.style.cssText = `
    background:var(--vscode-button-background);color:var(--vscode-button-foreground);
    border:1px solid var(--vscode-button-border, transparent);border-radius:7px;
    padding:4px 12px;cursor:pointer;font-size:11.5px;font-weight:600;
    font-family:var(--vscode-font-family);
  `;

  const doSave = () => {
    const val = isoInput.value.trim();
    teardown();
    opts.onSave(val || null);
  };
  const doCancel = () => {
    teardown();
    opts.onCancel();
  };

  saveBtn.addEventListener('click', doSave);
  cancelBtn.addEventListener('click', doCancel);

  footer.appendChild(todayBtn);
  footer.appendChild(clearBtn);
  footer.appendChild(cancelBtn);
  footer.appendChild(saveBtn);
  wrapper.appendChild(footer);

  // Keyboard trap + outside click dismiss
  wrapper.addEventListener(
    'keydown',
    (e: KeyboardEvent) => {
      if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); doSave(); return; }
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); doCancel(); return; }
      e.stopPropagation();
    },
    { signal },
  );
  const stopKeysEscaping = (e: Event) => e.stopPropagation();
  wrapper.addEventListener('keyup', stopKeysEscaping, { signal });
  wrapper.addEventListener('beforeinput', stopKeysEscaping, { signal });

  document.addEventListener(
    'mousedown',
    (e: MouseEvent) => {
      if (!wrapper.contains(e.target as Node) && !placeholder.contains(e.target as Node)) {
        doCancel();
      }
    },
    { signal, capture: true },
  );

  // Mount & position
  const host = insertDockedPanel({
    title: columnLabel,
    initialContent: '',
    isCode: false,
    validate: () => null,
    onSave: () => {},
    onCancel: () => {},
    anchorEl: opts.anchorEl,
    dockParent: opts.dockParent,
    dockAfter: opts.dockAfter,
  }, wrapper);
  hostCtl = preparePopoverHost(host);

  let placeBelow: boolean | null = null;
  const placePopover = () => {
    if (!wrapper.isConnected || !hostCtl) return;
    const margin = 8;
    const gap = 10;
    const hostRect = host.getBoundingClientRect();
    const anchor = opts.anchorEl;
    const aRect = anchor && anchor.isConnected ? anchor.getBoundingClientRect() : null;
    const width = Math.min(popoverWidth, hostRect.width - margin * 2);
    wrapper.style.width = `${width}px`;
    const height = wrapper.offsetHeight;
    const anchorCenter = aRect ? aRect.left - hostRect.left + aRect.width / 2 : hostRect.width / 2;
    const left = Math.min(Math.max(anchorCenter - width / 2, margin), Math.max(margin, hostRect.width - width - margin));
    const cellTop = aRect ? aRect.top - hostRect.top : margin;
    const cellBottom = aRect ? aRect.bottom - hostRect.top : margin;
    if (placeBelow === null) {
      const roomBelow = hostRect.height - cellBottom - gap - margin;
      const roomAbove = cellTop - gap - margin;
      placeBelow = roomBelow >= height || roomAbove < height;
    }
    const top = Math.max(margin, placeBelow ? cellBottom + gap : cellTop - gap - height);
    if (placeBelow) {
      hostCtl.growTo(top + height + margin);
    }
    wrapper.style.left = `${left}px`;
    wrapper.style.top = `${top}px`;

    const caretLeft = Math.min(Math.max(anchorCenter - left - 5, 14), width - 24);
    caret.style.left = `${caretLeft}px`;
    caret.style.transform = 'rotate(45deg)';
    if (placeBelow) {
      caret.style.top = '-6px';
      caret.style.bottom = '';
      caret.style.borderWidth = '1px 0 0 1px';
    } else {
      caret.style.bottom = '-6px';
      caret.style.top = '';
      caret.style.borderWidth = '0 1px 1px 0';
    }
  };

  placePopover();
  opts.dockAfter?.addEventListener('scroll', placePopover, { signal, passive: true });
  window.addEventListener('resize', placePopover, { signal });
  setTimeout(() => isoInput.focus(), 0);

  return placeholder;
}

function createDateEditor(opts: CellEditorOptions): HTMLElement {
  return createTemporalPopoverEditor(opts, 'date');
}

function createTimeEditor(opts: CellEditorOptions): HTMLElement {
  return createTemporalPopoverEditor(opts, 'time');
}

function createDateTimeEditor(opts: CellEditorOptions): HTMLElement {
  return createTemporalPopoverEditor(opts, 'datetime');
}

// ─── JSON Modal ───────────────────────────────────────────────────────

function createJsonEditor(opts: CellEditorOptions): HTMLElement {
  const formatted = formatJsonForEdit(opts.currentValue);

  if (getTextEditDepth(opts.columnType, opts.currentValue, !!opts.onOpenInEditor) === 'editor-tab' && opts.onOpenInEditor) {
    return openInEditorTab(opts, formatted, 'json');
  }

  return createModalEditor({
    title: `${opts.columnName} (JSON)`,
    initialContent: formatted,
    isCode: true,
    validate: (content) => {
      try { JSON.parse(content); return null; }
      catch (e) { return `Invalid JSON: ${(e as Error).message}`; }
    },
    onSave: (content) => {
      try { opts.onSave(JSON.parse(content)); }
      catch { opts.onSave(content); } // fallback: save as string
    },
    onCancel: opts.onCancel,
    modalMount: opts.modalMount,
    anchorEl: opts.anchorEl,
    dockParent: opts.dockParent,
    dockAfter: opts.dockAfter,
    editingRowEl: opts.editingRowEl,
    columnName: opts.columnName,
    columnType: opts.columnType,
    onOpenInEditor: opts.onOpenInEditor,
  });
}

// ─── Array Editor ─────────────────────────────────────────────────────

function createArrayEditor(opts: CellEditorOptions): HTMLElement {
  // Parse PostgreSQL array literal: {val1,val2,"val3"}
  const parseArrayLiteral = (v: any): string[] => {
    if (Array.isArray(v)) { return v.map(String); }
    if (typeof v !== 'string') { return []; }
    const s = v.trim();
    if (!s.startsWith('{') || !s.endsWith('}')) { return [s]; }
    // Simple split — handles basic cases (not nested arrays)
    return s.slice(1, -1).split(',').map(item => {
      item = item.trim();
      if (item.startsWith('"') && item.endsWith('"')) {
        return item.slice(1, -1).replace(/\\"/g, '"');
      }
      return item === 'NULL' ? '' : item;
    });
  };

  const toArrayLiteral = (items: string[]): string => {
    return '{' + items.map(item => {
      if (item === '' || item === 'NULL') { return 'NULL'; }
      if (item.includes(',') || item.includes('"') || item.includes('{')) {
        return '"' + item.replace(/"/g, '\\"') + '"';
      }
      return item;
    }).join(',') + '}';
  };

  const wrapper = document.createElement('div');
  wrapper.style.cssText = `
    background: var(--vscode-input-background);
    border: 1px solid var(--vscode-widget-border);
    border-radius: 3px;
    padding: 8px;
    width: 100%;
    box-sizing: border-box;
  `;

  const items = parseArrayLiteral(opts.currentValue);

  const header = document.createElement('div');
  header.style.cssText = 'display:flex;justify-content:space-between;margin-bottom:6px;';
  header.innerHTML = `<span style="font-size:11px;color:var(--vscode-descriptionForeground);">Array items (${opts.columnType})</span>`;

  const itemsContainer = document.createElement('div');
  itemsContainer.style.cssText =
    'display:flex;flex-direction:column;gap:4px;max-height:280px;overflow-y:auto;';

  const renderItems = () => {
    itemsContainer.innerHTML = '';
    items.forEach((item, idx) => {
      const row = document.createElement('div');
      row.style.cssText = 'display:flex;gap:4px;align-items:center;';

      const index = document.createElement('span');
      index.textContent = `[${idx}]`;
      index.style.cssText = 'font-size:10px;color:var(--vscode-descriptionForeground);min-width:28px;';

      const input = document.createElement('input');
      input.type = 'text';
      input.value = item;
      applyEditorBaseStyle(input);
      input.style.flex = '1';
      input.addEventListener('input', () => { items[idx] = input.value; });
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') { items.splice(idx + 1, 0, ''); renderItems(); }
        if (e.key === 'Escape') {
          e.preventDefault();
          applyDockedAnchorCellStyle(opts.anchorEl, false);
          applyEditingRowHighlight(opts.editingRowEl ?? null, false);
          opts.onCancel();
        }
      });

      const removeBtn = document.createElement('button');
      removeBtn.textContent = '×';
      removeBtn.style.cssText = `
        background:none;border:none;color:var(--vscode-errorForeground);
        cursor:pointer;font-size:14px;padding:0 4px;line-height:1;
      `;
      removeBtn.addEventListener('click', () => { items.splice(idx, 1); renderItems(); });

      row.appendChild(index);
      row.appendChild(input);
      row.appendChild(removeBtn);
      itemsContainer.appendChild(row);
    });
  };

  renderItems();

  const footer = document.createElement('div');
  footer.style.cssText = 'display:flex;gap:6px;margin-top:8px;justify-content:space-between;';

  const addBtn = document.createElement('button');
  addBtn.textContent = '+ Add item';
  addBtn.style.cssText = `
    background:none;border:1px solid var(--vscode-button-border,#555);
    color:var(--vscode-button-foreground);border-radius:2px;
    padding:2px 8px;cursor:pointer;font-size:11px;
  `;
  addBtn.addEventListener('click', () => { items.push(''); renderItems(); });

  const btnGroup = document.createElement('div');
  btnGroup.style.cssText = 'display:flex;gap:4px;';

  const saveBtn = document.createElement('button');
  saveBtn.textContent = 'Save';
  saveBtn.style.cssText = `
    background:var(--vscode-button-background);color:var(--vscode-button-foreground);
    border:none;border-radius:2px;padding:2px 10px;cursor:pointer;font-size:11px;
  `;
  saveBtn.addEventListener('click', () => {
    applyDockedAnchorCellStyle(opts.anchorEl, false);
    applyEditingRowHighlight(opts.editingRowEl ?? null, false);
    opts.onSave(toArrayLiteral(items));
  });

  const cancelBtn = document.createElement('button');
  cancelBtn.textContent = 'Cancel';
  cancelBtn.style.cssText = `
    background:none;border:1px solid var(--vscode-button-border,#555);
    color:var(--vscode-descriptionForeground);border-radius:2px;
    padding:2px 8px;cursor:pointer;font-size:11px;
  `;
  cancelBtn.addEventListener('click', () => {
    applyDockedAnchorCellStyle(opts.anchorEl, false);
    applyEditingRowHighlight(opts.editingRowEl ?? null, false);
    opts.onCancel();
  });

  btnGroup.appendChild(saveBtn);
  btnGroup.appendChild(cancelBtn);
  footer.appendChild(addBtn);
  footer.appendChild(btnGroup);

  wrapper.appendChild(header);
  wrapper.appendChild(itemsContainer);
  wrapper.appendChild(footer);

  const outer = document.createElement('div');
  outer.setAttribute('data-inline-editor', 'true');
  outer.style.cssText = `
    position:relative;
    width:100%;
    flex-shrink:0;
    box-sizing:border-box;
    padding:12px;
    margin:6px 0 0;
    background:var(--vscode-editor-background);
    border:2px solid var(--vscode-focusBorder);
    border-radius:4px;
    box-shadow:0 2px 12px rgba(0,0,0,0.28);
    display:flex;
    flex-direction:column;
    gap:8px;
  `;

  const titleBar = document.createElement('div');
  titleBar.style.cssText =
    'font-size:13px;font-weight:600;color:var(--vscode-editor-foreground);flex-shrink:0;';
  titleBar.textContent = `${opts.columnName} (${opts.columnType})`;

  outer.appendChild(titleBar);
  outer.appendChild(wrapper);

  applyEditingRowHighlight(opts.editingRowEl ?? null, true);
  applyDockedAnchorCellStyle(opts.anchorEl, true);
  insertDockedPanel(
    {
      title: `${opts.columnName} array`,
      initialContent: '',
      isCode: false,
      validate: () => null,
      onSave: () => {},
      onCancel: () => {},
      anchorEl: opts.anchorEl,
      dockParent: opts.dockParent,
      dockAfter: opts.dockAfter,
      editingRowEl: opts.editingRowEl ?? null,
    },
    outer,
  );
  outer.scrollIntoView({ block: 'nearest', behavior: 'smooth' });

  return createDockedCellIndicator(opts.columnName, `${opts.columnName} (${opts.columnType})`);
}

// ─── FK Dropdown ──────────────────────────────────────────────────────

function createFkEditor(opts: CellEditorOptions): HTMLElement {
  const wrapper = document.createElement('div');
  wrapper.style.cssText = 'position:relative;min-width:180px;';

  const input = document.createElement('input');
  input.type = 'text';
  input.value = opts.currentValue != null ? String(opts.currentValue) : '';
  input.placeholder = 'Search...';
  applyEditorBaseStyle(input);

  const dropdown = document.createElement('div');
  dropdown.style.cssText = `
    position:absolute;top:100%;left:0;right:0;
    background:var(--vscode-dropdown-background,#252526);
    border:1px solid var(--vscode-focusBorder);
    border-top:none;border-radius:0 0 3px 3px;
    max-height:200px;overflow-y:auto;z-index:9999;
    box-shadow:0 4px 8px rgba(0,0,0,0.3);
    display:none;
  `;

  let debounceTimer: any;
  const pendingCallbacks = new Map<string, (rows: any[], cols: string[]) => void>();

  const showLoading = () => {
    dropdown.style.display = 'block';
    dropdown.innerHTML = '<div style="padding:8px;color:var(--vscode-descriptionForeground);font-size:11px;">Loading...</div>';
  };

  const populateDropdown = (rows: any[], columns: string[]) => {
    dropdown.innerHTML = '';
    if (rows.length === 0) {
      dropdown.innerHTML = '<div style="padding:8px;color:var(--vscode-descriptionForeground);font-size:11px;">No matches</div>';
      return;
    }

    rows.forEach(row => {
      const item = document.createElement('div');
      const displayValue = row[columns[0]];
      const secondaryValue = columns[1] ? ` — ${row[columns[1]]}` : '';
      item.style.cssText = `
        padding:5px 8px;cursor:pointer;font-size:12px;
        border-bottom:1px solid var(--vscode-widget-border);
      `;
      item.innerHTML = `<strong>${displayValue}</strong><span style="color:var(--vscode-descriptionForeground);font-size:11px;">${secondaryValue}</span>`;
      item.addEventListener('mousedown', (e) => {
        e.preventDefault();
        opts.onSave(displayValue);
        dropdown.style.display = 'none';
      });
      item.addEventListener('mouseover', () => { item.style.background = 'var(--vscode-list-hoverBackground)'; });
      item.addEventListener('mouseout', () => { item.style.background = ''; });
      dropdown.appendChild(item);
    });
  };

  const search = (text: string) => {
    if (!opts.onFkLookup) { return; }
    showLoading();
    const requestId = Math.random().toString(36).slice(2);
    pendingCallbacks.set(requestId, populateDropdown);
    opts.onFkLookup(text, (rows, cols) => {
      const cb = pendingCallbacks.get(requestId);
      if (cb) { cb(rows, cols); pendingCallbacks.delete(requestId); }
    });
  };

  input.addEventListener('input', () => {
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => search(input.value), 300);
  });

  input.addEventListener('focus', () => {
    dropdown.style.display = 'block';
    if (dropdown.children.length === 0) { search(input.value); }
  });

  input.addEventListener('blur', () => {
    setTimeout(() => { dropdown.style.display = 'none'; }, 150);
  });

  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { opts.onSave(input.value); dropdown.style.display = 'none'; }
    if (e.key === 'Escape') { opts.onCancel(); dropdown.style.display = 'none'; }
  });

  wrapper.appendChild(input);
  wrapper.appendChild(dropdown);
  setTimeout(() => { input.focus(); input.select(); search(''); }, 0);
  return wrapper;
}

// ─── Bottom-docked multi-line editors (notebook output = sandboxed iframe) ──
//
// `position:fixed` and high z-index cannot overlap adjacent notebook cells.
// Editors are injected in-flow below the table scroll area (sandboxed iframe).

/** Matches footer Commit accent — marks the grid cell tied to the bottom docked editor */
const PG_EDIT_AMBER = '#f59e0b';

function applyDockedAnchorCellStyle(anchorEl: HTMLElement | undefined, active: boolean) {
  const td = anchorEl;
  if (!td || td.tagName.toLowerCase() !== 'td') {
    return;
  }
  if (active) {
    td.style.boxSizing = 'border-box';
    td.style.boxShadow = 'inset 0 0 0 1.5px var(--vscode-focusBorder)';
    td.style.background = 'color-mix(in srgb, var(--vscode-focusBorder) 10%, transparent)';
    td.style.verticalAlign = 'middle';
  } else {
    td.style.boxShadow = '';
    td.style.border = '';
    td.style.background = '';
    td.style.color = '';
    td.style.verticalAlign = '';
    td.style.boxSizing = '';
  }
}

function createDockedCellIndicator(columnLabel: string, title: string): HTMLElement {
  const el = document.createElement('div');
  el.style.cssText = `
    display:inline-flex;
    align-items:center;
    gap:5px;
    padding:3px 8px;
    font-family:var(--vscode-editor-font-family, monospace);
    font-size:11px;
    font-weight:600;
    color:var(--vscode-editor-foreground);
    border:1px solid color-mix(in srgb, var(--vscode-focusBorder) 45%, transparent);
    border-radius:6px;
    background:color-mix(in srgb, var(--vscode-focusBorder) 12%, var(--vscode-editor-background));
    white-space:nowrap;
    overflow:hidden;
    text-overflow:ellipsis;
    max-width:100%;
    box-sizing:border-box;
  `;
  el.textContent = `✎ ${columnLabel}`;
  el.title = title;
  el.setAttribute('aria-label', `Editing ${columnLabel}`);
  return el;
}

function applyEditingRowHighlight(row: HTMLElement | null | undefined, active: boolean) {
  if (!row) {
    return;
  }
  if (active) {
    row.classList.add('pg-row-editing');
    row.style.background =
      'color-mix(in srgb, var(--vscode-list-inactiveSelectionBackground) 38%, transparent)';
    row.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' });
  } else {
    row.classList.remove('pg-row-editing');
    row.style.background = '';
  }
}

const POPOVER_MAX_WIDTH_PX = 640;

interface PopoverHostControl {
  /** Grow the host's min-height so an absolutely positioned popover fits inside it. */
  growTo(px: number): void;
  restore(): void;
}

/**
 * The popover is absolutely positioned inside the output container. Make that
 * container a positioning context and remember how to undo any height reservation.
 */
function preparePopoverHost(host: HTMLElement): PopoverHostControl {
  const prevPosition = host.style.position;
  const prevMinHeight = host.style.minHeight;
  if (window.getComputedStyle(host).position === 'static') {
    host.style.position = 'relative';
  }
  return {
    growTo(px: number) {
      if (px > host.getBoundingClientRect().height) {
        host.style.minHeight = `${Math.ceil(px)}px`;
      }
    },
    restore() {
      host.style.position = prevPosition;
      host.style.minHeight = prevMinHeight;
    },
  };
}

function insertDockedPanel(opts: ModalEditorOptions, panel: HTMLElement): HTMLElement {
  if (opts.dockParent) {
    if (opts.dockAfter?.parentNode === opts.dockParent) {
      opts.dockParent.insertBefore(panel, opts.dockAfter.nextSibling);
    } else {
      opts.dockParent.appendChild(panel);
    }
    return opts.dockParent;
  }
  const container = opts.anchorEl ? findOutputContainer(opts.anchorEl) : document.body;
  container.appendChild(panel);
  return container;
}

interface ModalEditorOptions {
  title: string;
  initialContent: string;
  isCode: boolean;
  validate: (content: string) => string | null;
  onSave: (content: string) => void;
  onCancel: () => void;
  /** Ignored (kept for interface compat). */
  modalMount?: HTMLElement;
  /** The cell <td> — used to find the output container and scroll into view. */
  anchorEl?: HTMLElement;
  dockParent?: HTMLElement;
  dockAfter?: HTMLElement;
  editingRowEl?: HTMLTableRowElement | null;
  /** Shown in the table cell while the popover is open. */
  columnName?: string;
  columnType?: string;
  onOpenInEditor?: (request: ExternalEditRequest) => void;
}

/**
 * Walk up from `start` looking for the output-level container that the
 * TableRenderer lives in (the `viewContainer` created in renderer_v2).
 * Falls back to the closest scrollable ancestor or document.body.
 */
function findOutputContainer(start: HTMLElement): HTMLElement {
  let el: HTMLElement | null = start;
  while (el) {
    if (el.style.position === 'relative' && el.style.overflow === 'hidden') {
      return el.parentElement ?? el;
    }
    const tag = el.tagName.toLowerCase();
    if (tag === 'body' || tag === 'html') break;
    el = el.parentElement;
  }
  return document.body;
}

// ─── Format detection & Tree View utilities ────────────────────────

function getFormatType(columnType?: string, content?: string): 'json' | 'xml' | 'html' | null {
  const type = (columnType || '').toLowerCase().trim();
  if (type === 'json' || type === 'jsonb') return 'json';
  if (type === 'xml') return 'xml';
  if (type === 'html') return 'html';

  if (content) {
    const trimmed = content.trim();
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
      try { JSON.parse(trimmed); return 'json'; } catch {}
    }
    if (trimmed.startsWith('<')) {
      const lower = trimmed.toLowerCase();
      if (lower.startsWith('<!doctype html') || lower.includes('<html') || lower.includes('<body')) {
        return 'html';
      }
      try {
        const doc = new DOMParser().parseFromString(trimmed, 'application/xml');
        if (!doc.querySelector('parsererror')) return 'xml';
      } catch {}
    }
  }
  return null;
}

function prettyFormatXmlOrHtml(xmlStr: string, isHtml: boolean = false): string {
  const parser = new DOMParser();
  const doc = parser.parseFromString(xmlStr, isHtml ? 'text/html' : 'application/xml');
  const parserError = doc.querySelector('parsererror');
  if (parserError) {
    return xmlStr;
  }

  const root = isHtml ? (doc.body.children.length > 0 ? doc.body : doc.documentElement) : doc.documentElement;
  if (!root) return xmlStr;

  function serialize(node: Node, depth: number): string {
    const indent = '  '.repeat(depth);
    if (node.nodeType === Node.ELEMENT_NODE) {
      const element = node as Element;
      const tagName = element.tagName.toLowerCase();

      let attrs = '';
      Array.from(element.attributes).forEach(attr => {
        attrs += ` ${attr.name}="${attr.value}"`;
      });

      const childNodes = Array.from(element.childNodes);
      if (childNodes.length === 0) {
        return `${indent}<${tagName}${attrs} />`;
      }

      if (childNodes.length === 1 && childNodes[0].nodeType === Node.TEXT_NODE) {
        const text = childNodes[0].textContent?.trim() || '';
        return `${indent}<${tagName}${attrs}>${text}</${tagName}>`;
      }

      let childrenSerialized = '';
      childNodes.forEach(child => {
        const str = serialize(child, depth + 1);
        if (str.trim()) {
          childrenSerialized += str + '\n';
        }
      });

      return `${indent}<${tagName}${attrs}>\n${childrenSerialized}${indent}</${tagName}>`;
    } else if (node.nodeType === Node.TEXT_NODE) {
      const text = node.textContent?.trim();
      return text ? `${indent}${text}` : '';
    } else if (node.nodeType === Node.COMMENT_NODE) {
      return `${indent}<!-- ${node.textContent?.trim()} -->`;
    }
    return '';
  }

  if (root === doc.body && isHtml && doc.body.children.length > 0) {
    return Array.from(doc.body.childNodes)
      .map(child => serialize(child, 0))
      .filter(Boolean)
      .join('\n');
  }

  return serialize(root, 0);
}

function renderJsonTree(data: any): HTMLElement {
  const container = document.createElement('div');
  container.className = 'json-tree-container';
  container.style.cssText = `
    font-family: var(--vscode-editor-font-family, monospace);
    font-size: 13px;
    line-height: 1.6;
    color: var(--vscode-editor-foreground, #cccccc);
    background: var(--vscode-editor-background, #1e1e1e);
    padding: 10px;
    border: 1px solid var(--vscode-widget-border, #3c3c3c);
    border-radius: 4px;
    max-height: 320px;
    overflow-y: auto;
    user-select: text;
  `;

  function createNode(key: string | null, value: any, isLast: boolean): HTMLElement {
    const node = document.createElement('div');
    node.style.marginLeft = '16px';
    node.style.position = 'relative';

    if (key !== null) {
      const keySpan = document.createElement('span');
      keySpan.textContent = `"${key}": `;
      keySpan.style.color = 'var(--vscode-symbolIcon-propertyForeground, #9cdcfe)';
      node.appendChild(keySpan);
    }

    if (value === null) {
      const valSpan = document.createElement('span');
      valSpan.textContent = 'null';
      valSpan.style.color = 'var(--vscode-debugConsole-red, #f48771)';
      valSpan.style.fontWeight = 'bold';
      node.appendChild(valSpan);
    } else if (typeof value === 'boolean') {
      const valSpan = document.createElement('span');
      valSpan.textContent = String(value);
      valSpan.style.color = 'var(--vscode-debugConsole-blue, #4fc1ff)';
      node.appendChild(valSpan);
    } else if (typeof value === 'number') {
      const valSpan = document.createElement('span');
      valSpan.textContent = String(value);
      valSpan.style.color = 'var(--vscode-debugConsole-green, #b5cea8)';
      node.appendChild(valSpan);
    } else if (typeof value === 'string') {
      const valSpan = document.createElement('span');
      valSpan.textContent = `"${value}"`;
      valSpan.style.color = 'var(--vscode-debugConsole-orange, #ce9178)';
      valSpan.style.wordBreak = 'break-all';
      node.appendChild(valSpan);
    } else if (typeof value === 'object') {
      const isArray = Array.isArray(value);
      const openBracket = isArray ? '[' : '{';
      const closeBracket = isArray ? ']' : '}';
      const keys = Object.keys(value);
      const size = keys.length;

      const collapsable = document.createElement('span');
      collapsable.style.cursor = 'pointer';

      const arrow = document.createElement('span');
      arrow.textContent = '▼ ';
      arrow.className = 'json-arrow';
      arrow.style.cssText = `
        display: inline-block;
        font-size: 9px;
        color: var(--vscode-descriptionForeground, #8e8e8e);
        width: 12px;
        transition: transform 0.1s ease;
      `;

      const bracketSpan = document.createElement('span');
      bracketSpan.textContent = openBracket;
      bracketSpan.style.color = 'var(--vscode-editor-foreground, #cccccc)';

      collapsable.appendChild(arrow);
      collapsable.appendChild(bracketSpan);
      node.appendChild(collapsable);

      const childrenContainer = document.createElement('div');
      childrenContainer.className = 'json-body';
      childrenContainer.style.borderLeft = '1px dashed var(--vscode-widget-border, #3c3c3c)';
      childrenContainer.style.marginLeft = '6px';
      childrenContainer.style.paddingLeft = '10px';

      if (size === 0) {
        arrow.style.visibility = 'hidden';
        const emptySpan = document.createElement('span');
        emptySpan.textContent = closeBracket;
        node.appendChild(emptySpan);
      } else {
        keys.forEach((k, idx) => {
          const childNode = createNode(isArray ? null : k, value[k], idx === size - 1);
          childrenContainer.appendChild(childNode);
        });
        node.appendChild(childrenContainer);

        const collapsedPreview = document.createElement('span');
        collapsedPreview.className = 'json-preview';
        collapsedPreview.style.cssText = `
          display: none;
          color: var(--vscode-descriptionForeground, #8e8e8e);
          font-style: italic;
          font-size: 11px;
          margin-left: 4px;
        `;
        collapsedPreview.textContent = isArray ? `... ${size} items ...` : `... ${size} keys ...`;
        node.appendChild(collapsedPreview);

        const closeBracketSpan = document.createElement('span');
        closeBracketSpan.textContent = closeBracket;
        closeBracketSpan.style.color = 'var(--vscode-editor-foreground, #cccccc)';
        node.appendChild(closeBracketSpan);

        let collapsed = false;
        const toggle = () => {
          collapsed = !collapsed;
          if (collapsed) {
            arrow.textContent = '▶ ';
            childrenContainer.style.display = 'none';
            collapsedPreview.style.display = 'inline';
          } else {
            arrow.textContent = '▼ ';
            childrenContainer.style.display = 'block';
            collapsedPreview.style.display = 'none';
          }
        };
        collapsable.addEventListener('click', (e) => {
          e.stopPropagation();
          toggle();
        });
      }
    }

    if (!isLast) {
      const comma = document.createElement('span');
      comma.textContent = ',';
      node.appendChild(comma);
    }

    return node;
  }

  container.appendChild(createNode(null, data, true));
  return container;
}

function renderXmlTree(xmlStr: string): HTMLElement {
  const parser = new DOMParser();
  const doc = parser.parseFromString(xmlStr, 'application/xml');

  const container = document.createElement('div');
  container.className = 'xml-tree-container';
  container.style.cssText = `
    font-family: var(--vscode-editor-font-family, monospace);
    font-size: 13px;
    line-height: 1.6;
    color: var(--vscode-editor-foreground, #cccccc);
    background: var(--vscode-editor-background, #1e1e1e);
    padding: 10px;
    border: 1px solid var(--vscode-widget-border, #3c3c3c);
    border-radius: 4px;
    max-height: 320px;
    overflow-y: auto;
    user-select: text;
  `;

  function createXmlNode(node: Node, isLast: boolean): HTMLElement {
    const el = document.createElement('div');
    el.style.marginLeft = '16px';
    el.style.position = 'relative';

    if (node.nodeType === Node.ELEMENT_NODE) {
      const element = node as Element;
      const tagName = element.tagName;
      
      const childNodes = Array.from(element.childNodes).filter(child => {
        if (child.nodeType === Node.TEXT_NODE) {
          return (child.textContent?.trim() || '').length > 0;
        }
        return true;
      });

      const hasChildren = childNodes.some(n => n.nodeType === Node.ELEMENT_NODE);
      const hasText = childNodes.length === 1 && childNodes[0].nodeType === Node.TEXT_NODE;

      const header = document.createElement('span');

      let arrow: HTMLElement | null = null;
      if (hasChildren) {
        arrow = document.createElement('span');
        arrow.textContent = '▼ ';
        arrow.className = 'xml-arrow';
        arrow.style.cssText = `
          display: inline-block;
          font-size: 9px;
          color: var(--vscode-descriptionForeground, #8e8e8e);
          width: 12px;
          cursor: pointer;
          transition: transform 0.1s ease;
        `;
        header.appendChild(arrow);
      }

      const openTag = document.createElement('span');
      openTag.textContent = `<${tagName}`;
      openTag.style.color = 'var(--vscode-symbolIcon-classForeground, #569cd6)';
      header.appendChild(openTag);

      Array.from(element.attributes).forEach(attr => {
        const attrSpan = document.createElement('span');
        attrSpan.textContent = ` ${attr.name}=`;
        attrSpan.style.color = 'var(--vscode-symbolIcon-propertyForeground, #9cdcfe)';

        const attrValSpan = document.createElement('span');
        attrValSpan.textContent = `"${attr.value}"`;
        attrValSpan.style.color = 'var(--vscode-debugConsole-orange, #ce9178)';

        header.appendChild(attrSpan);
        header.appendChild(attrValSpan);
      });

      const openTagEnd = document.createElement('span');
      openTagEnd.textContent = '>';
      openTagEnd.style.color = 'var(--vscode-symbolIcon-classForeground, #569cd6)';
      header.appendChild(openTagEnd);
      el.appendChild(header);

      if (hasChildren) {
        const childrenContainer = document.createElement('div');
        childrenContainer.className = 'xml-body';
        childrenContainer.style.borderLeft = '1px dashed var(--vscode-widget-border, #3c3c3c)';
        childrenContainer.style.marginLeft = '6px';
        childrenContainer.style.paddingLeft = '10px';

        childNodes.forEach((child, idx) => {
          childrenContainer.appendChild(createXmlNode(child, idx === childNodes.length - 1));
        });
        el.appendChild(childrenContainer);

        const collapsedPreview = document.createElement('span');
        collapsedPreview.className = 'xml-preview';
        collapsedPreview.style.cssText = `
          display: none;
          color: var(--vscode-descriptionForeground, #8e8e8e);
          font-style: italic;
          font-size: 11px;
          margin-left: 4px;
        `;
        collapsedPreview.textContent = '...';
        el.appendChild(collapsedPreview);

        const closeTag = document.createElement('span');
        closeTag.textContent = `</${tagName}>`;
        closeTag.style.color = 'var(--vscode-symbolIcon-classForeground, #569cd6)';
        el.appendChild(closeTag);

        let collapsed = false;
        const toggle = () => {
          collapsed = !collapsed;
          if (collapsed) {
            if (arrow) arrow.textContent = '▶ ';
            childrenContainer.style.display = 'none';
            collapsedPreview.style.display = 'inline';
          } else {
            if (arrow) arrow.textContent = '▼ ';
            childrenContainer.style.display = 'block';
            collapsedPreview.style.display = 'none';
          }
        };

        if (arrow) {
          arrow.addEventListener('click', (e) => {
            e.stopPropagation();
            toggle();
          });
        }
        openTag.style.cursor = 'pointer';
        openTag.addEventListener('click', (e) => {
          e.stopPropagation();
          toggle();
        });
      } else if (hasText) {
        const textSpan = document.createElement('span');
        textSpan.textContent = childNodes[0].textContent;
        textSpan.style.color = 'var(--vscode-editor-foreground, #cccccc)';
        el.appendChild(textSpan);

        const closeTag = document.createElement('span');
        closeTag.textContent = `</${tagName}>`;
        closeTag.style.color = 'var(--vscode-symbolIcon-classForeground, #569cd6)';
        el.appendChild(closeTag);
      } else {
        openTagEnd.textContent = ' />';
      }
    } else if (node.nodeType === Node.TEXT_NODE) {
      const textSpan = document.createElement('span');
      textSpan.textContent = node.textContent;
      textSpan.style.color = 'var(--vscode-editor-foreground, #cccccc)';
      el.appendChild(textSpan);
    } else if (node.nodeType === Node.COMMENT_NODE) {
      const commentSpan = document.createElement('span');
      commentSpan.textContent = `<!--${node.textContent}-->`;
      commentSpan.style.color = 'var(--vscode-commentForeground, #6a9955)';
      el.appendChild(commentSpan);
    }

    return el;
  }

  if (doc.documentElement) {
    container.appendChild(createXmlNode(doc.documentElement, true));
  }
  return container;
}

function renderHtmlTree(htmlStr: string): HTMLElement {
  const parser = new DOMParser();
  const doc = parser.parseFromString(htmlStr, 'text/html');

  const container = document.createElement('div');
  container.className = 'html-tree-container';
  container.style.cssText = `
    font-family: var(--vscode-editor-font-family, monospace);
    font-size: 13px;
    line-height: 1.6;
    color: var(--vscode-editor-foreground, #cccccc);
    background: var(--vscode-editor-background, #1e1e1e);
    padding: 10px;
    border: 1px solid var(--vscode-widget-border, #3c3c3c);
    border-radius: 4px;
    max-height: 320px;
    overflow-y: auto;
    user-select: text;
  `;

  const hasHtmlTag = /<html/i.test(htmlStr);
  const root = hasHtmlTag ? doc.documentElement : (doc.body.children.length > 0 ? doc.body : doc.documentElement);

  function createHtmlDomNode(node: Node, isLast: boolean): HTMLElement {
    const el = document.createElement('div');
    el.style.marginLeft = '16px';
    el.style.position = 'relative';

    if (node.nodeType === Node.ELEMENT_NODE) {
      const element = node as Element;
      const tagName = element.tagName.toLowerCase();
      
      const childNodes = Array.from(element.childNodes).filter(child => {
        if (child.nodeType === Node.TEXT_NODE) {
          return (child.textContent?.trim() || '').length > 0;
        }
        return true;
      });

      const childElements = childNodes.filter(n => n.nodeType === Node.ELEMENT_NODE);
      const hasChildren = childElements.length > 0;
      const hasText = childNodes.length === 1 && childNodes[0].nodeType === Node.TEXT_NODE;

      const header = document.createElement('span');

      let arrow: HTMLElement | null = null;
      if (hasChildren) {
        arrow = document.createElement('span');
        arrow.textContent = '▼ ';
        arrow.className = 'html-arrow';
        arrow.style.cssText = `
          display: inline-block;
          font-size: 9px;
          color: var(--vscode-descriptionForeground, #8e8e8e);
          width: 12px;
          cursor: pointer;
          transition: transform 0.1s ease;
        `;
        header.appendChild(arrow);
      }

      const openTag = document.createElement('span');
      openTag.textContent = `<${tagName}`;
      openTag.style.color = 'var(--vscode-symbolIcon-classForeground, #569cd6)';
      header.appendChild(openTag);

      Array.from(element.attributes).forEach(attr => {
        const attrSpan = document.createElement('span');
        attrSpan.textContent = ` ${attr.name}=`;
        attrSpan.style.color = 'var(--vscode-symbolIcon-propertyForeground, #9cdcfe)';

        const attrValSpan = document.createElement('span');
        attrValSpan.textContent = `"${attr.value}"`;
        attrValSpan.style.color = 'var(--vscode-debugConsole-orange, #ce9178)';

        header.appendChild(attrSpan);
        header.appendChild(attrValSpan);
      });

      const openTagEnd = document.createElement('span');
      openTagEnd.textContent = '>';
      openTagEnd.style.color = 'var(--vscode-symbolIcon-classForeground, #569cd6)';
      header.appendChild(openTagEnd);
      el.appendChild(header);

      if (hasChildren) {
        const childrenContainer = document.createElement('div');
        childrenContainer.className = 'html-body';
        childrenContainer.style.borderLeft = '1px dashed var(--vscode-widget-border, #3c3c3c)';
        childrenContainer.style.marginLeft = '6px';
        childrenContainer.style.paddingLeft = '10px';

        childNodes.forEach((child, idx) => {
          childrenContainer.appendChild(createHtmlDomNode(child, idx === childNodes.length - 1));
        });
        el.appendChild(childrenContainer);

        const collapsedPreview = document.createElement('span');
        collapsedPreview.className = 'html-preview';
        collapsedPreview.style.cssText = `
          display: none;
          color: var(--vscode-descriptionForeground, #8e8e8e);
          font-style: italic;
          font-size: 11px;
          margin-left: 4px;
        `;
        collapsedPreview.textContent = '...';
        el.appendChild(collapsedPreview);

        const closeTag = document.createElement('span');
        closeTag.textContent = `</${tagName}>`;
        closeTag.style.color = 'var(--vscode-symbolIcon-classForeground, #569cd6)';
        el.appendChild(closeTag);

        let collapsed = false;
        const toggle = () => {
          collapsed = !collapsed;
          if (collapsed) {
            if (arrow) arrow.textContent = '▶ ';
            childrenContainer.style.display = 'none';
            collapsedPreview.style.display = 'inline';
          } else {
            if (arrow) arrow.textContent = '▼ ';
            childrenContainer.style.display = 'block';
            collapsedPreview.style.display = 'none';
          }
        };

        if (arrow) {
          arrow.addEventListener('click', (e) => {
            e.stopPropagation();
            toggle();
          });
        }
        openTag.style.cursor = 'pointer';
        openTag.addEventListener('click', (e) => {
          e.stopPropagation();
          toggle();
        });
      } else if (hasText) {
        const textSpan = document.createElement('span');
        textSpan.textContent = childNodes[0].textContent;
        textSpan.style.color = 'var(--vscode-editor-foreground, #cccccc)';
        el.appendChild(textSpan);

        const closeTag = document.createElement('span');
        closeTag.textContent = `</${tagName}>`;
        closeTag.style.color = 'var(--vscode-symbolIcon-classForeground, #569cd6)';
        el.appendChild(closeTag);
      } else {
        openTagEnd.textContent = ' />';
      }
    } else if (node.nodeType === Node.TEXT_NODE) {
      const textSpan = document.createElement('span');
      textSpan.textContent = node.textContent;
      textSpan.style.color = 'var(--vscode-editor-foreground, #cccccc)';
      el.appendChild(textSpan);
    } else if (node.nodeType === Node.COMMENT_NODE) {
      const commentSpan = document.createElement('span');
      commentSpan.textContent = `<!--${node.textContent}-->`;
      commentSpan.style.color = 'var(--vscode-commentForeground, #6a9955)';
      el.appendChild(commentSpan);
    }

    return el;
  }

  if (root === doc.body && !hasHtmlTag) {
    const childNodes = Array.from(root.childNodes).filter(child => {
      if (child.nodeType === Node.TEXT_NODE) {
        return (child.textContent?.trim() || '').length > 0;
      }
      return true;
    });
    childNodes.forEach((child, idx) => {
      container.appendChild(createHtmlDomNode(child, idx === childNodes.length - 1));
    });
  } else if (root) {
    container.appendChild(createHtmlDomNode(root, true));
  }
  return container;
}

function createModalEditor(opts: ModalEditorOptions): HTMLElement {
  const columnLabel =
    opts.columnName?.trim() ||
    opts.title.replace(/\s*\([^)]*\)\s*$/, '').trim() ||
    opts.title;

  const placeholder = createDockedCellIndicator(columnLabel, opts.title);

  const showEditor = () => {
    applyEditingRowHighlight(opts.editingRowEl ?? null, true);
    applyDockedAnchorCellStyle(opts.anchorEl, true);

    const wrapper = document.createElement('div');
    wrapper.setAttribute('data-inline-editor', 'true');
    wrapper.setAttribute('role', 'dialog');
    wrapper.setAttribute('aria-label', `Edit ${columnLabel}`);
    // Overlay inside the output frame (positioned by placePopover): it never pushes the grid.
    wrapper.style.cssText = `
      position:absolute;
      left:8px;
      top:8px;
      z-index:50;
      width:${POPOVER_MAX_WIDTH_PX}px;
      max-width:calc(100% - 16px);
      box-sizing:border-box;
      padding:14px 16px;
      background:var(--vscode-editor-background);
      border:1px solid color-mix(in srgb, var(--vscode-widget-border) 88%, transparent);
      border-radius:12px;
      box-shadow:0 16px 40px -10px rgba(0,0,0,0.32), 0 4px 12px rgba(0,0,0,0.12);
      display:flex;
      flex-direction:column;
      gap:10px;
    `;
    const caret = document.createElement('div');
    caret.setAttribute('aria-hidden', 'true');
    caret.style.cssText = `
      position:absolute;width:10px;height:10px;box-sizing:border-box;
      background:var(--vscode-editor-background);
      border:1px solid color-mix(in srgb, var(--vscode-widget-border) 88%, transparent);
      pointer-events:none;
    `;
    wrapper.appendChild(caret);

    // ── Title bar ──
    const titleBar = document.createElement('div');
    titleBar.style.cssText = 'display:flex;align-items:center;gap:8px;flex-shrink:0;';
    const titleMain = document.createElement('span');
    titleMain.style.cssText = 'font-family:var(--vscode-editor-font-family,monospace);font-size:12.5px;font-weight:600;color:var(--vscode-editor-foreground);letter-spacing:-0.01em;';
    titleMain.textContent = columnLabel;
    titleBar.appendChild(titleMain);

    const typeMatch = opts.columnType?.trim() || opts.title.match(/\(([^)]+)\)\s*$/)?.[1]?.trim() || '';
    if (typeMatch) {
      const typePill = document.createElement('span');
      typePill.textContent = typeMatch;
      typePill.style.cssText = `
        font-family:var(--vscode-editor-font-family,monospace);
        font-size:10px;
        font-weight:500;
        padding:1px 7px;
        border-radius:999px;
        color:var(--vscode-descriptionForeground);
        background:color-mix(in srgb, var(--vscode-editor-foreground) 6%, transparent);
        border:1px solid color-mix(in srgb, var(--vscode-widget-border) 65%, transparent);
      `;
      titleBar.appendChild(typePill);
    }

    const statusEl = document.createElement('span');
    statusEl.style.cssText = 'font-size:11px;font-family:var(--vscode-editor-font-family,monospace);color:var(--vscode-descriptionForeground);margin-left:auto;margin-right:8px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0;';
    const titleHint = document.createElement('span');
    titleHint.style.cssText = 'font-family:var(--vscode-editor-font-family,monospace);font-size:10.5px;color:var(--vscode-descriptionForeground);opacity:0.8;white-space:nowrap;';
    titleHint.textContent = 'Ctrl+↵ Save · Esc';
    titleBar.appendChild(statusEl);
    titleBar.appendChild(titleHint);

    // ── Textarea ──
    const textarea = document.createElement('textarea');
    textarea.value = opts.initialContent;
    textarea.style.cssText = `
      background:var(--vscode-input-background, var(--vscode-editor-background));
      color:var(--vscode-input-foreground, var(--vscode-editor-foreground));
      border:1px solid color-mix(in srgb, var(--vscode-widget-border) 82%, transparent);
      border-radius:8px;
      padding:10px 12px;
      font-family:var(--vscode-editor-font-family,monospace);
      font-size:12px;
      line-height:1.5;
      resize:vertical;
      min-height:120px;
      max-height:300px;
      outline:none;
      width:100%;
      box-sizing:border-box;
      transition:border-color 0.14s ease, box-shadow 0.14s ease;
    `;
    textarea.addEventListener('focus', () => {
      textarea.style.borderColor = 'var(--vscode-focusBorder)';
      textarea.style.boxShadow = '0 0 0 2px color-mix(in srgb, var(--vscode-focusBorder) 18%, transparent)';
    });
    textarea.addEventListener('blur', () => {
      textarea.style.borderColor = 'color-mix(in srgb, var(--vscode-widget-border) 82%, transparent)';
      textarea.style.boxShadow = 'none';
    });

    // ── Error display ──
    const errorDiv = document.createElement('div');
    errorDiv.style.cssText = 'color:var(--vscode-errorForeground);font-size:11px;min-height:0;flex-shrink:0;';

    // ── Button row ──
    const btnRow = document.createElement('div');
    btnRow.style.cssText = `
      display:flex;
      align-items:center;
      gap:8px;
      padding-top:10px;
      border-top:1px solid color-mix(in srgb, var(--vscode-widget-border) 55%, transparent);
      flex-shrink:0;
    `;

    // Detect format type
    const formatType = getFormatType(opts.columnType, opts.initialContent);
    const activeFormat = formatType || (opts.isCode ? 'json' : null);

    const secondaryBtnCss = `
      background:transparent;
      border:1px solid color-mix(in srgb, var(--vscode-widget-border) 82%, transparent);
      color:var(--vscode-editor-foreground);
      border-radius:7px;
      padding:5px 11px;
      cursor:pointer;
      font-size:11.5px;
      font-weight:500;
      font-family:var(--vscode-font-family);
      transition:background 0.12s ease, border-color 0.12s ease;
    `;

    let formatBtn: HTMLButtonElement | null = null;
    if (activeFormat) {
      formatBtn = document.createElement('button');
      formatBtn.type = 'button';
      formatBtn.textContent = activeFormat === 'json' ? 'Format JSON' : (activeFormat === 'xml' ? 'Format XML' : 'Format HTML');
      formatBtn.style.cssText = secondaryBtnCss;
      formatBtn.addEventListener('click', () => {
        try {
          if (activeFormat === 'json') {
            textarea.value = JSON.stringify(JSON.parse(textarea.value), null, 2);
          } else {
            textarea.value = prettyFormatXmlOrHtml(textarea.value, activeFormat === 'html');
          }
          errorDiv.textContent = '';
          updateStatus();
        } catch (e) {
          errorDiv.textContent = `Cannot format: ${(e as Error).message}`;
        }
      });
      btnRow.appendChild(formatBtn);
    }

    if (activeFormat === 'json') {
      const minifyBtn = document.createElement('button');
      minifyBtn.type = 'button';
      minifyBtn.textContent = 'Minify';
      minifyBtn.style.cssText = secondaryBtnCss;
      minifyBtn.addEventListener('click', () => {
        try {
          textarea.value = JSON.stringify(JSON.parse(textarea.value));
          errorDiv.textContent = '';
          updateStatus();
        } catch (e) {
          errorDiv.textContent = `Cannot minify: ${(e as Error).message}`;
        }
      });
      btnRow.appendChild(minifyBtn);
    }

    let openEditorBtn: HTMLButtonElement | null = null;
    if (opts.onOpenInEditor) {
      openEditorBtn = document.createElement('button');
      openEditorBtn.type = 'button';
      openEditorBtn.textContent = 'Open in editor ↗';
      openEditorBtn.title = 'Edit in a full VS Code editor tab; Ctrl+S stages the change here';
      openEditorBtn.style.cssText = `
        background:transparent;
        border:none;
        color:var(--vscode-textLink-foreground, var(--vscode-focusBorder));
        padding:4px 6px;
        border-radius:6px;
        cursor:pointer;
        font-size:11.5px;
        font-weight:500;
        font-family:var(--vscode-font-family);
      `;
      btnRow.appendChild(openEditorBtn);
    }

    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.textContent = 'Cancel';
    cancelBtn.style.cssText = secondaryBtnCss + 'margin-left:auto;';

    const saveBtn = document.createElement('button');
    saveBtn.type = 'button';
    saveBtn.textContent = 'Save';
    saveBtn.style.cssText = `
      background:var(--vscode-button-background);
      color:var(--vscode-button-foreground);
      border:1px solid var(--vscode-button-border, transparent);
      border-radius:7px;
      padding:5px 15px;
      cursor:pointer;
      font-size:11.5px;
      font-weight:600;
      font-family:var(--vscode-font-family);
      box-shadow:0 1px 2px rgba(0,0,0,0.14);
    `;

    btnRow.appendChild(cancelBtn);
    btnRow.appendChild(saveBtn);

    // ── Tab containers & views ──
    const tabsContainer = document.createElement('div');
    const editorTabContainer = document.createElement('div');
    const viewerTabContainer = document.createElement('div');
    
    editorTabContainer.appendChild(textarea);
    viewerTabContainer.style.cssText = 'width:100%;box-sizing:border-box;display:none;';

    let activeTab: 'edit' | 'view' = 'edit';

    if (activeFormat) {
      tabsContainer.style.cssText = `
        display:inline-flex;
        align-items:center;
        gap:3px;
        padding:3px;
        width:fit-content;
        border-radius:9px;
        border:1px solid color-mix(in srgb, var(--vscode-widget-border) 75%, transparent);
        background:color-mix(in srgb, var(--vscode-editor-background) 93%, var(--vscode-editor-foreground) 7%);
        flex-shrink:0;
      `;
      
      const tabEdit = document.createElement('button');
      tabEdit.type = 'button';
      tabEdit.textContent = 'Edit Raw';
      
      const tabView = document.createElement('button');
      tabView.type = 'button';
      tabView.textContent = 'Formatted View';
      
      const applyTabStyle = (btn: HTMLButtonElement, active: boolean) => {
        btn.style.cssText = `
          background: ${active ? 'var(--vscode-editor-background)' : 'transparent'};
          color: ${active ? 'var(--vscode-editor-foreground)' : 'var(--vscode-descriptionForeground)'};
          border: 1px solid ${active ? 'color-mix(in srgb, var(--vscode-widget-border) 82%, transparent)' : 'transparent'};
          border-radius: 6px;
          box-shadow: ${active ? '0 1px 2px rgba(0,0,0,0.12)' : 'none'};
          padding: 4px 10px;
          font-size: 11.5px;
          font-weight: ${active ? '600' : '500'};
          cursor: pointer;
          outline: none;
        `;
      };

      const switchTab = (tab: 'edit' | 'view') => {
        activeTab = tab;
        if (tab === 'edit') {
          applyTabStyle(tabEdit, true);
          applyTabStyle(tabView, false);
          editorTabContainer.style.display = 'block';
          viewerTabContainer.style.display = 'none';
          if (formatBtn) formatBtn.style.display = 'inline-block';
          setTimeout(() => textarea.focus(), 0);
        } else {
          applyTabStyle(tabEdit, false);
          applyTabStyle(tabView, true);
          editorTabContainer.style.display = 'none';
          viewerTabContainer.style.display = 'block';
          if (formatBtn) formatBtn.style.display = 'none';

          viewerTabContainer.innerHTML = '';
          const currentVal = textarea.value;
          if (!currentVal.trim()) {
            viewerTabContainer.innerHTML = '<div style="padding: 10px; color: var(--vscode-descriptionForeground); font-style: italic;">No content to display</div>';
            return;
          }

          if (activeFormat === 'json') {
            try {
              const parsed = JSON.parse(currentVal);
              const toolbar = document.createElement('div');
              toolbar.style.cssText = 'display:flex;gap:6px;margin-bottom:6px;justify-content:flex-end;';
              
              const expandBtn = document.createElement('button');
              expandBtn.textContent = 'Expand All';
              expandBtn.style.cssText = 'background:none;border:1px solid var(--vscode-button-border,#555);color:var(--vscode-descriptionForeground);border-radius:2px;padding:2px 6px;cursor:pointer;font-size:11px;';
              
              const collapseBtn = document.createElement('button');
              collapseBtn.textContent = 'Collapse All';
              collapseBtn.style.cssText = 'background:none;border:1px solid var(--vscode-button-border,#555);color:var(--vscode-descriptionForeground);border-radius:2px;padding:2px 6px;cursor:pointer;font-size:11px;';
              
              toolbar.appendChild(expandBtn);
              toolbar.appendChild(collapseBtn);
              viewerTabContainer.appendChild(toolbar);

              const treeEl = renderJsonTree(parsed);
              viewerTabContainer.appendChild(treeEl);

              expandBtn.addEventListener('click', () => {
                const arrows = treeEl.querySelectorAll('.json-arrow');
                const bodies = treeEl.querySelectorAll('.json-body');
                const previews = treeEl.querySelectorAll('.json-preview');
                arrows.forEach(el => el.textContent = '▼ ');
                bodies.forEach(el => (el as HTMLElement).style.display = 'block');
                previews.forEach(el => (el as HTMLElement).style.display = 'none');
              });

              collapseBtn.addEventListener('click', () => {
                const arrows = treeEl.querySelectorAll('.json-arrow');
                const bodies = treeEl.querySelectorAll('.json-body');
                const previews = treeEl.querySelectorAll('.json-preview');
                arrows.forEach(el => el.textContent = '▶ ');
                bodies.forEach(el => (el as HTMLElement).style.display = 'none');
                previews.forEach(el => (el as HTMLElement).style.display = 'inline');
              });
            } catch (e) {
              const errBanner = document.createElement('div');
              errBanner.style.cssText = 'color:var(--vscode-errorForeground);padding:10px;border:1px solid var(--vscode-errorForeground);background:rgba(244,67,54,0.08);border-radius:4px;font-size:12px;font-family:monospace;';
              errBanner.textContent = `Invalid JSON: ${(e as Error).message}`;
              viewerTabContainer.appendChild(errBanner);
            }
          } else if (activeFormat === 'xml' || activeFormat === 'html') {
            const isHtml = activeFormat === 'html';
            const parser = new DOMParser();
            const doc = parser.parseFromString(currentVal, isHtml ? 'text/html' : 'application/xml');
            const parseError = doc.querySelector('parsererror');

            if (parseError) {
              const errBanner = document.createElement('div');
              errBanner.style.cssText = 'color:var(--vscode-errorForeground);padding:10px;border:1px solid var(--vscode-errorForeground);background:rgba(244,67,54,0.08);border-radius:4px;font-size:12px;font-family:monospace;';
              errBanner.appendChild(document.createTextNode('Parse Error: '));
              errBanner.appendChild(document.createTextNode(parseError.textContent || ''));
              viewerTabContainer.appendChild(errBanner);
            } else {
              const toolbar = document.createElement('div');
              toolbar.style.cssText = 'display:flex;gap:6px;margin-bottom:6px;justify-content:flex-end;';
              
              const expandBtn = document.createElement('button');
              expandBtn.textContent = 'Expand All';
              expandBtn.style.cssText = 'background:none;border:1px solid var(--vscode-button-border,#555);color:var(--vscode-descriptionForeground);border-radius:2px;padding:2px 6px;cursor:pointer;font-size:11px;';
              
              const collapseBtn = document.createElement('button');
              collapseBtn.textContent = 'Collapse All';
              collapseBtn.style.cssText = 'background:none;border:1px solid var(--vscode-button-border,#555);color:var(--vscode-descriptionForeground);border-radius:2px;padding:2px 6px;cursor:pointer;font-size:11px;';
              
              toolbar.appendChild(expandBtn);
              toolbar.appendChild(collapseBtn);
              viewerTabContainer.appendChild(toolbar);

              const treeEl = isHtml ? renderHtmlTree(currentVal) : renderXmlTree(currentVal);
              viewerTabContainer.appendChild(treeEl);

              const arrowClass = isHtml ? '.html-arrow' : '.xml-arrow';
              const bodyClass = isHtml ? '.html-body' : '.xml-body';
              const previewClass = isHtml ? '.html-preview' : '.xml-preview';

              expandBtn.addEventListener('click', () => {
                const arrows = treeEl.querySelectorAll(arrowClass);
                const bodies = treeEl.querySelectorAll(bodyClass);
                const previews = treeEl.querySelectorAll(previewClass);
                arrows.forEach(el => el.textContent = '▼ ');
                bodies.forEach(el => (el as HTMLElement).style.display = 'block');
                previews.forEach(el => (el as HTMLElement).style.display = 'none');
              });

              collapseBtn.addEventListener('click', () => {
                const arrows = treeEl.querySelectorAll(arrowClass);
                const bodies = treeEl.querySelectorAll(bodyClass);
                const previews = treeEl.querySelectorAll(previewClass);
                arrows.forEach(el => el.textContent = '▶ ');
                bodies.forEach(el => (el as HTMLElement).style.display = 'none');
                previews.forEach(el => (el as HTMLElement).style.display = 'inline');
              });
            }
          }
        }
      };

      tabEdit.addEventListener('click', () => switchTab('edit'));
      tabView.addEventListener('click', () => switchTab('view'));
      
      applyTabStyle(tabEdit, true);
      applyTabStyle(tabView, false);

      tabsContainer.appendChild(tabEdit);
      tabsContainer.appendChild(tabView);
    }

    // ── Lifecycle ──
    const keyboardTrapAbort = new AbortController();
    const { signal } = keyboardTrapAbort;

    const stopKeysEscaping = (e: Event) => { e.stopPropagation(); };

    let hostCtl: PopoverHostControl | null = null;

    const updateStatus = () => {
      const value = textarea.value;
      const bytes = utf8Length(value);
      const size = bytes >= 1024 ? `${(bytes / 1024).toFixed(1)} KB` : `${bytes} B`;
      let state = '';
      let color = 'var(--vscode-descriptionForeground)';
      if (activeFormat === 'json' && bytes <= 256 * 1024) {
        try {
          JSON.parse(value);
          state = '● valid JSON · ';
          color = 'var(--vscode-testing-iconPassed, #73c991)';
        } catch (e) {
          state = `● ${(e as Error).message.slice(0, 60)} · `;
          color = 'var(--vscode-errorForeground)';
        }
      }
      statusEl.textContent = `${state}${size}`;
      statusEl.style.color = color;
    };
    textarea.addEventListener('input', updateStatus);
    updateStatus();

    const teardown = () => {
      keyboardTrapAbort.abort();
      hostCtl?.restore();
      applyDockedAnchorCellStyle(opts.anchorEl, false);
      applyEditingRowHighlight(opts.editingRowEl ?? null, false);
      if (wrapper.parentNode) {
        wrapper.parentNode.removeChild(wrapper);
      }
    };

    const doSave = () => {
      const err = opts.validate(textarea.value);
      if (err) { errorDiv.textContent = err; return; }
      teardown();
      opts.onSave(textarea.value);
    };

    const doCancel = () => {
      teardown();
      opts.onCancel();
    };

    // Keyboard trap: stop host keybindings from stealing focus
    wrapper.addEventListener(
      'keydown',
      (e: KeyboardEvent) => {
        if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
          e.preventDefault(); e.stopPropagation(); doSave(); return;
        }
        if (e.key === 'Escape') {
          e.preventDefault(); e.stopPropagation(); doCancel(); return;
        }
        e.stopPropagation();
      },
      { signal },
    );
    wrapper.addEventListener('keyup', stopKeysEscaping, { signal });
    wrapper.addEventListener('beforeinput', stopKeysEscaping, { signal });
    wrapper.addEventListener('compositionend', stopKeysEscaping, { signal });

    saveBtn.addEventListener('click', doSave);
    cancelBtn.addEventListener('click', doCancel);
    openEditorBtn?.addEventListener('click', () => {
      const content = textarea.value;
      teardown();
      opts.onOpenInEditor?.({ content, format: activeFormat ?? 'text' });
      opts.onCancel();
    });

    // ── Assemble & mount ──
    wrapper.appendChild(titleBar);
    if (activeFormat) {
      wrapper.appendChild(tabsContainer);
    }
    wrapper.appendChild(editorTabContainer);
    if (activeFormat) {
      wrapper.appendChild(viewerTabContainer);
    }
    wrapper.appendChild(errorDiv);
    wrapper.appendChild(btnRow);

    const host = insertDockedPanel(opts, wrapper);
    hostCtl = preparePopoverHost(host);

    let placeBelow: boolean | null = null;
    const placePopover = () => {
      if (!wrapper.isConnected || !hostCtl) { return; }
      const margin = 8;
      const gap = 10;
      const hostRect = host.getBoundingClientRect();
      const anchor = opts.anchorEl;
      const aRect = anchor && anchor.isConnected ? anchor.getBoundingClientRect() : null;
      const width = Math.max(260, Math.min(POPOVER_MAX_WIDTH_PX, hostRect.width - margin * 2));
      wrapper.style.width = `${width}px`;
      const height = wrapper.offsetHeight;
      const anchorCenter = aRect ? aRect.left - hostRect.left + aRect.width / 2 : hostRect.width / 2;
      const left = Math.min(
        Math.max(anchorCenter - width / 2, margin),
        Math.max(margin, hostRect.width - width - margin),
      );
      const cellTop = aRect ? aRect.top - hostRect.top : margin;
      const cellBottom = aRect ? aRect.bottom - hostRect.top : margin;
      if (placeBelow === null) {
        const roomBelow = hostRect.height - cellBottom - gap - margin;
        const roomAbove = cellTop - gap - margin;
        // Prefer below the cell; flip above only when that fits and below does not.
        placeBelow = roomBelow >= height || roomAbove < height;
      }
      const top = Math.max(margin, placeBelow ? cellBottom + gap : cellTop - gap - height);
      if (placeBelow) {
        // Neither side fits: grow the output once instead of covering the cell.
        hostCtl.growTo(top + height + margin);
      }
      wrapper.style.left = `${left}px`;
      wrapper.style.top = `${top}px`;

      const caretLeft = Math.min(Math.max(anchorCenter - left - 6, 14), width - 26);
      caret.style.left = `${caretLeft}px`;
      caret.style.transform = 'rotate(45deg)';
      if (placeBelow) {
        caret.style.top = '-7px';
        caret.style.bottom = '';
        caret.style.borderWidth = '1.5px 0 0 1.5px';
      } else {
        caret.style.bottom = '-7px';
        caret.style.top = '';
        caret.style.borderWidth = '0 1.5px 1.5px 0';
      }
    };

    placePopover();
    opts.dockAfter?.addEventListener('scroll', placePopover, { signal, passive: true });
    window.addEventListener('resize', placePopover, { signal });
    setTimeout(() => { textarea.focus(); textarea.setSelectionRange(0, 0); textarea.scrollTop = 0; }, 0);
  };

  showEditor();
  return placeholder;
}
