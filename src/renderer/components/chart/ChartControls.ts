import { ChartRenderOptions } from '../../../common/types';
import { getNumericColumns } from '../../utils/formatting';

export interface ChartControlsProps {
  columns: string[];
  columnTypes?: Record<string, string>;
  rows: any[];
  onConfigChange: (config: ChartRenderOptions) => void;
}

/**
 * Numeric PostgreSQL type names used for Y-axis auto-detection.
 */
const NUMERIC_PG_TYPES = new Set([
  'int2', 'int4', 'int8', 'float4', 'float8', 'numeric', 'decimal',
  'money', 'real', 'double precision', 'bigint', 'integer', 'smallint'
]);

/**
 * Detect numeric columns using PostgreSQL column type metadata when available,
 * falling back to value-based heuristics.
 */
export function detectNumericColumns(
  columns: string[],
  rows: any[],
  columnTypes?: Record<string, string>
): string[] {
  if (columnTypes && Object.keys(columnTypes).length > 0) {
    const byType = columns.filter(col => {
      const t = (columnTypes[col] || '').toLowerCase().trim();
      return NUMERIC_PG_TYPES.has(t) || t.startsWith('int') || t.startsWith('float') || t.startsWith('numeric');
    });
    if (byType.length > 0) return byType;
  }
  // Fallback: value-based detection
  return getNumericColumns(columns, rows);
}

/**
 * Auto-detect X and Y axis columns:
 *   - Y-axis: numeric columns
 *   - X-axis: first non-numeric column (or first column if all are numeric)
 */
export function autoDetectAxes(
  columns: string[],
  rows: any[],
  columnTypes?: Record<string, string>
): { xAxis: string; yAxes: string[] } {
  const numericCols = detectNumericColumns(columns, rows, columnTypes);
  const numericSet = new Set(numericCols);

  const firstNonNumeric = columns.find(col => !numericSet.has(col));
  const xAxis = firstNonNumeric ?? columns[0] ?? '';
  const yAxes = numericCols.length > 0 ? [numericCols[0]] : [];

  return { xAxis, yAxes };
}

export class ChartControls {
  private container: HTMLElement;
  private props: ChartControlsProps;

  // State — only the five required controls
  private selectedChartType: string = 'bar';
  private selectedXAxis: string = '';
  private selectedYAxis: string[] = [];
  private useLogScale: boolean = false;
  private showLegend: boolean = true;

  constructor(container: HTMLElement, props: ChartControlsProps) {
    this.container = container;
    this.props = props;

    // Auto-detect axes on first render (Requirement 7.3)
    const { xAxis, yAxes } = autoDetectAxes(props.columns, props.rows, props.columnTypes);
    this.selectedXAxis = xAxis;
    this.selectedYAxis = yAxes;

    this.createUI();
    this.emitConfig();
  }

  /** Call when data changes to re-validate selections. */
  public updateProps(newProps: Partial<ChartControlsProps>) {
    this.props = { ...this.props, ...newProps };
    if (!this.props.columns.includes(this.selectedXAxis)) {
      const { xAxis, yAxes } = autoDetectAxes(this.props.columns, this.props.rows, this.props.columnTypes);
      this.selectedXAxis = xAxis;
      this.selectedYAxis = yAxes;
    }
  }

  private createUI() {
    this.container.innerHTML = '';
    this.container.style.cssText = [
      'width: 172px',
      'min-width: 172px',
      'max-width: 172px',
      'display: flex',
      'flex-direction: column',
      'gap: 12px',
      'height: 100%',
      'overflow-y: auto',
      'padding: 12px',
      'box-sizing: border-box',
      'border-right: 1px solid color-mix(in srgb, var(--vscode-widget-border) 55%, transparent)',
      'background: color-mix(in srgb, var(--vscode-editor-background) 97%, var(--vscode-editor-foreground) 3%)',
    ].join('; ');

    const numericCols = detectNumericColumns(this.props.columns, this.props.rows, this.props.columnTypes);

    // ── 1. Chart Type (2x3 segmented pill grid) ────────────────────
    const typeGroup = this.makeGroup('Chart Type');
    const typeGrid = document.createElement('div');
    typeGrid.style.cssText = [
      'display: grid',
      'grid-template-columns: repeat(2, 1fr)',
      'gap: 3px',
      'padding: 3px',
      'border-radius: 9px',
      'border: 1px solid color-mix(in srgb, var(--vscode-widget-border) 72%, transparent)',
      'background: color-mix(in srgb, var(--vscode-editor-background) 93%, var(--vscode-editor-foreground) 7%)',
    ].join('; ');

    const chartTypes: [string, string][] = [
      ['bar', 'Bar'],
      ['line', 'Line'],
      ['area', 'Area'],
      ['pie', 'Pie'],
      ['doughnut', 'Ring'],
      ['stackedBar', 'Stack'],
    ];
    const typeBtns: Array<{ id: string; btn: HTMLButtonElement }> = [];
    const syncTypeButtons = () => {
      typeBtns.forEach(({ id, btn }) => {
        const active = id === this.selectedChartType;
        btn.style.background = active ? 'var(--vscode-editor-background)' : 'transparent';
        btn.style.color = active ? 'var(--vscode-editor-foreground)' : 'var(--vscode-descriptionForeground)';
        btn.style.borderColor = active ? 'color-mix(in srgb, var(--vscode-widget-border) 82%, transparent)' : 'transparent';
        btn.style.boxShadow = active ? '0 1px 2px rgba(0,0,0,0.12)' : 'none';
        btn.style.fontWeight = active ? '600' : '500';
      });
    };

    chartTypes.forEach(([id, label]) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = label;
      btn.style.cssText = [
        'padding: 5px 4px',
        'font-size: 11px',
        'font-family: var(--vscode-font-family)',
        'border-radius: 6px',
        'border: 1px solid transparent',
        'cursor: pointer',
        'transition: background 0.14s ease, color 0.14s ease, box-shadow 0.14s ease',
      ].join('; ');
      btn.onclick = () => {
        this.selectedChartType = id;
        syncTypeButtons();
        this.emitConfig();
      };
      typeBtns.push({ id, btn });
      typeGrid.appendChild(btn);
    });
    syncTypeButtons();
    typeGroup.appendChild(typeGrid);
    this.container.appendChild(typeGroup);

    // ── 2. X-Axis ──────────────────────────────────────────────────
    const xGroup = this.makeGroup('X-Axis');
    const xSelect = this.makeSelect(
      this.props.columns.map(c => [c, c]),
      this.selectedXAxis
    );
    xSelect.onchange = () => {
      this.selectedXAxis = xSelect.value;
      this.emitConfig();
    };
    xGroup.appendChild(xSelect);
    this.container.appendChild(xGroup);

    // ── 3. Y-Axis ──────────────────────────────────────────────────
    const yGroup = this.makeGroup('Y-Axis');
    const yOptions: [string, string][] = numericCols.length > 0
      ? numericCols.map(c => [c, c])
      : [];
    const ySelect = this.makeSelect(
      yOptions.length > 0 ? yOptions : [['', '(no numeric columns)']],
      this.selectedYAxis[0] ?? ''
    );
    if (yOptions.length === 0) {
      ySelect.disabled = true;
    }
    this.selectedYAxis = ySelect.value ? [ySelect.value] : [];
    ySelect.onchange = () => {
      this.selectedYAxis = ySelect.value ? [ySelect.value] : [];
      this.emitConfig();
    };
    yGroup.appendChild(ySelect);
    this.container.appendChild(yGroup);

    // ── 4. Toggles ─────────────────────────────────────────────────
    const toggleBox = document.createElement('div');
    toggleBox.style.cssText = [
      'display: flex',
      'flex-direction: column',
      'gap: 8px',
      'padding-top: 10px',
      'border-top: 1px solid color-mix(in srgb, var(--vscode-widget-border) 50%, transparent)',
    ].join('; ');

    toggleBox.appendChild(this.makeToggleRow('Log Scale', this.useLogScale, (checked) => {
      this.useLogScale = checked;
      this.emitConfig();
    }));

    toggleBox.appendChild(this.makeToggleRow('Legend', this.showLegend, (checked) => {
      this.showLegend = checked;
      this.emitConfig();
    }));

    this.container.appendChild(toggleBox);
  }

  private makeGroup(labelText: string): HTMLElement {
    const group = document.createElement('div');
    group.style.cssText = 'display: flex; flex-direction: column; gap: 5px;';
    group.appendChild(this.makeLabel(labelText));
    return group;
  }

  private makeLabel(text: string): HTMLElement {
    const label = document.createElement('div');
    label.textContent = text;
    label.style.cssText = [
      'font-family: var(--vscode-editor-font-family, monospace)',
      'font-size: 10px',
      'font-weight: 500',
      'letter-spacing: 0.08em',
      'text-transform: uppercase',
      'color: var(--vscode-descriptionForeground)',
    ].join('; ');
    return label;
  }

  private makeSelect(options: [string, string][], selectedValue: string): HTMLSelectElement {
    const sel = document.createElement('select');
    sel.style.cssText = [
      'width: 100%',
      'padding: 5px 8px',
      'border: 1px solid color-mix(in srgb, var(--vscode-widget-border) 82%, transparent)',
      'background: var(--vscode-input-background, var(--vscode-editor-background))',
      'color: var(--vscode-input-foreground, var(--vscode-editor-foreground))',
      'border-radius: 7px',
      'font-size: 11.5px',
      'font-family: var(--vscode-font-family)',
      'box-sizing: border-box',
      'outline: none',
      'cursor: pointer',
    ].join('; ');
    sel.addEventListener('focus', () => { sel.style.borderColor = 'var(--vscode-focusBorder)'; });
    sel.addEventListener('blur', () => { sel.style.borderColor = 'color-mix(in srgb, var(--vscode-widget-border) 82%, transparent)'; });
    options.forEach(([val, text]) => {
      const opt = document.createElement('option');
      opt.value = val;
      opt.textContent = text;
      if (val === selectedValue) opt.selected = true;
      sel.appendChild(opt);
    });
    return sel;
  }

  private makeToggleRow(
    label: string,
    initialValue: boolean,
    onChange: (checked: boolean) => void
  ): HTMLElement {
    let checked = initialValue;
    const row = document.createElement('button');
    row.type = 'button';
    row.setAttribute('role', 'switch');
    row.setAttribute('aria-checked', String(checked));
    row.style.cssText = [
      'display: flex',
      'align-items: center',
      'justify-content: space-between',
      'gap: 8px',
      'width: 100%',
      'padding: 2px 0',
      'background: transparent',
      'border: none',
      'cursor: pointer',
      'color: var(--vscode-editor-foreground)',
      'font-family: var(--vscode-font-family)',
      'font-size: 11.5px',
      'text-align: left',
    ].join('; ');

    const lbl = document.createElement('span');
    lbl.textContent = label;

    const track = document.createElement('span');
    track.style.cssText = [
      'position: relative',
      'display: inline-flex',
      'align-items: center',
      'width: 28px',
      'height: 16px',
      'border-radius: 999px',
      'transition: background 0.16s ease',
      'flex-shrink: 0',
    ].join('; ');

    const knob = document.createElement('span');
    knob.style.cssText = [
      'width: 12px',
      'height: 12px',
      'border-radius: 50%',
      'background: #fff',
      'box-shadow: 0 1px 2px rgba(0,0,0,0.28)',
      'transition: transform 0.16s ease',
    ].join('; ');
    track.appendChild(knob);

    const sync = () => {
      row.setAttribute('aria-checked', String(checked));
      track.style.background = checked
        ? 'var(--vscode-button-background, #3d6fe0)'
        : 'color-mix(in srgb, var(--vscode-widget-border) 85%, transparent)';
      knob.style.transform = checked ? 'translateX(14px)' : 'translateX(2px)';
    };
    sync();

    row.onclick = () => {
      checked = !checked;
      sync();
      onChange(checked);
    };

    row.appendChild(lbl);
    row.appendChild(track);
    return row;
  }

  private resolveThemeTextColor(): string {
    if (typeof window === 'undefined' || typeof document === 'undefined') {
      return '#888888';
    }
    const styles = getComputedStyle(this.container);
    return (
      styles.getPropertyValue('--vscode-descriptionForeground').trim() ||
      styles.getPropertyValue('--vscode-editor-foreground').trim() ||
      '#6b7280'
    );
  }

  private emitConfig() {
    const numericCols = detectNumericColumns(this.props.columns, this.props.rows, this.props.columnTypes);
    const config: ChartRenderOptions = {
      type: this.selectedChartType,
      xAxisCol: this.selectedXAxis,
      yAxisCols: this.selectedYAxis,
      numericCols,
      useLogScale: this.useLogScale,
      legendPosition: this.showLegend ? 'bottom' : 'hidden',
      showGridX: false,
      showGridY: true,
      showLabels: true,
      dateFormat: 'YYYY-MM-DD',
      textColor: this.resolveThemeTextColor(),
    };
    this.props.onConfigChange(config);
  }
}
