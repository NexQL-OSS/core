import { Chart, ChartType, TooltipPositionerFunction } from 'chart.js';
import { ensureChartJsRegistered } from './chartJsRegister';
import { createGradient, darkenColor, formatDate, isDateColumn } from '../../utils/formatting';
import { ChartRenderOptions } from '../../../common/types';
import { getThemeChartPalette } from '../../../ui/renderer/rendererConstants';

// Signature NexQL prism palette (blue -> indigo -> purple -> magenta -> orange -> amber)
const NEXQL_PRISM: Array<{ top: string; bottom: string; stroke: string }> = [
  { top: 'rgba(61, 111, 224, 0.88)', bottom: 'rgba(108, 76, 214, 0.42)', stroke: '#3d6fe0' },
  { top: 'rgba(108, 76, 214, 0.88)', bottom: 'rgba(162, 59, 201, 0.42)', stroke: '#6c4cd6' },
  { top: 'rgba(224, 56, 143, 0.88)', bottom: 'rgba(242, 107, 58, 0.42)', stroke: '#e0388f' },
  { top: 'rgba(242, 107, 58, 0.88)', bottom: 'rgba(245, 178, 58, 0.42)', stroke: '#f26b3a' },
  { top: 'rgba(162, 59, 201, 0.88)', bottom: 'rgba(224, 56, 143, 0.42)', stroke: '#a23bc9' },
  { top: 'rgba(245, 178, 58, 0.88)', bottom: 'rgba(242, 107, 58, 0.38)', stroke: '#f5b23a' },
];

function makePrismGradient(ctx: CanvasRenderingContext2D, idx: number, vertical: boolean, customColor?: string): CanvasGradient | string {
  const swatch = NEXQL_PRISM[Math.abs(idx) % NEXQL_PRISM.length];
  const grad = vertical
    ? ctx.createLinearGradient(0, 0, 0, 320)
    : ctx.createLinearGradient(0, 0, 480, 0);
  if (customColor) {
    grad.addColorStop(0, customColor);
    grad.addColorStop(1, customColor);
    return grad;
  }
  grad.addColorStop(0, swatch.top);
  grad.addColorStop(1, swatch.bottom);
  return grad;
}

function getDefaultColors(): string[] {
  return NEXQL_PRISM.map((s) => s.top);
}

function getBorderColors(): string[] {
  return NEXQL_PRISM.map((s) => s.stroke);
}


export class ChartRenderer {
  private chartInstance: Chart | null = null;

  constructor(private canvas: HTMLCanvasElement) { }

  public render(rows: any[], options: ChartRenderOptions) {
    ensureChartJsRegistered();
    // Destroy existing chart
    this.destroy();

    if (!rows || rows.length === 0 || options.yAxisCols.length === 0) {
      this.drawEmptyMessage(
        !rows || rows.length === 0
          ? 'No rows to chart.'
          : 'No numeric column available for the Y-axis.'
      );
      return;
    }

    // 1. Prepare Data (Sort & Limit)
    let chartData = [...rows];
    this.sortData(chartData, options);

    if (options.limitRows && options.limitRows > 0 && chartData.length > options.limitRows) {
      chartData = chartData.slice(0, options.limitRows);
    }

    // 2. Prepare Labels
    const isXAxisDate = isDateColumn(options.xAxisCol);
    const labels = chartData.map(row => {
      const value = row[options.xAxisCol];
      if (isXAxisDate && value) {
        return formatDate(value, options.dateFormat || 'YYYY-MM-DD');
      }
      return String(value ?? '');
    });

    // 3. Prepare Configuration
    let chartType: ChartType = 'bar';
    let datasets: any[] = [];
    let chartOptions: any = this.getBaseChartOptions(options);

    // 4. Build Datasets based on Type
    if (options.type === 'bar' || options.type === 'stackedBar') {
      chartType = 'bar';
      this.buildBarDatasets(chartData, labels, datasets, options);
      if (options.type === 'stackedBar') {
        chartOptions.scales.x.stacked = true;
        chartOptions.scales.y.stacked = true;
      }
    } else if (options.type === 'line') {
      chartType = 'line';
      this.buildLineDatasets(chartData, labels, datasets, options);
    } else if (options.type === 'area') {
      chartType = 'line';
      this.buildAreaDatasets(chartData, labels, datasets, options);
    } else if (options.type === 'pie' || options.type === 'doughnut') {
      chartType = options.type as ChartType;
      this.buildPieDatasets(chartData, labels, datasets, options, chartOptions);
    }

    // 5. Add Custom Plugins
    const plugins = [
      this.createDataLabelsPlugin(options),
      this.createBlurPlugin(options)
    ];

    // 6. Create Chart
    this.chartInstance = new Chart(this.canvas, {
      type: chartType,
      data: { labels, datasets },
      options: chartOptions,
      plugins
    });
  }

  public exportImage(format: 'png' | 'jpeg' = 'png'): string {
    if (!this.chartInstance) return '';
    return this.chartInstance.toBase64Image(format);
  }

  public destroy() {
    if (this.chartInstance) {
      this.chartInstance.destroy();
      this.chartInstance = null;
    }
  }

  private drawEmptyMessage(text: string) {
    const ctx = this.canvas.getContext('2d');
    if (!ctx) return;
    const { width, height } = this.canvas.getBoundingClientRect();
    if (width === 0 || height === 0) return;
    this.canvas.width = width;
    this.canvas.height = height;
    ctx.clearRect(0, 0, width, height);
    ctx.fillStyle = 'rgba(128, 128, 128, 0.8)';
    ctx.font = '13px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, width / 2, height / 2);
  }

  private sortData(data: any[], options: ChartRenderOptions) {
    if (options.sortBy === 'none') return;

    data.sort((a, b) => {
      const valA = a[options.xAxisCol];
      const valB = b[options.xAxisCol];
      const yA = parseFloat(a[options.yAxisCols[0]]) || 0;
      const yB = parseFloat(b[options.yAxisCols[0]]) || 0;

      if (options.sortBy === 'label-asc') return String(valA).localeCompare(String(valB));
      if (options.sortBy === 'label-desc') return String(valB).localeCompare(String(valA));
      if (options.sortBy === 'value-asc') return yA - yB;
      if (options.sortBy === 'value-desc') return yB - yA;
      return 0;
    });
  }

  private getBaseChartOptions(options: ChartRenderOptions): any {
    const isHorizontal = options.horizontalBars && (options.type === 'bar' || options.type === 'stackedBar');
    const monoFont = "'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, Consolas, monospace";
    const gridColor = 'rgba(128, 128, 148, 0.16)';

    // Subtle nexql.astrx.dev dot-grid canvas backdrop
    if (this.canvas.parentElement) {
      this.canvas.parentElement.style.backgroundImage =
        'radial-gradient(rgba(128, 120, 160, 0.16) 0.7px, transparent 0.7px)';
      this.canvas.parentElement.style.backgroundSize = '18px 18px';
      this.canvas.parentElement.style.padding = '14px 18px';
    }

    return {
      responsive: true,
      maintainAspectRatio: false,
      indexAxis: isHorizontal ? 'y' : 'x',
      animation: { duration: 480, easing: 'easeOutQuart' },
      layout: { padding: { top: 8, right: 12, bottom: 4, left: 4 } },
      plugins: {
        title: {
          display: !!options.chartTitle,
          text: options.chartTitle,
          color: options.textColor,
          font: { size: 13, weight: '600' }
        },
        legend: {
          display: options.legendPosition !== 'hidden',
          position: options.legendPosition === 'hidden' ? 'top' : options.legendPosition,
          labels: {
            color: options.textColor,
            usePointStyle: true,
            pointStyle: 'circle',
            boxWidth: 7,
            boxHeight: 7,
            padding: 16,
            font: { family: monoFont, size: 11 }
          }
        },
        tooltip: {
          backgroundColor: 'rgba(15, 18, 28, 0.94)',
          titleColor: '#e6edf3',
          bodyColor: '#c9d1d9',
          borderColor: 'rgba(224, 164, 204, 0.28)',
          borderWidth: 1,
          cornerRadius: 8,
          padding: 10,
          boxPadding: 5,
          usePointStyle: true,
          titleFont: { size: 11.5, weight: '600' },
          bodyFont: { family: monoFont, size: 11 },
        },
        datalabels: options.showDataLabels ? {
          color: options.textColor,
          font: { family: monoFont, size: 10, weight: '600' },
          anchor: 'end',
          align: 'top',
          formatter: (value: number) => value.toLocaleString()
        } : false
      },
      scales: {
        x: {
          border: { display: false },
          ticks: { color: options.textColor, font: { family: monoFont, size: 10.5 }, padding: 6 },
          grid: { display: !!options.showGridX, color: gridColor }
        },
        y: {
          type: options.useLogScale ? 'logarithmic' : 'linear',
          border: { display: false },
          ticks: { color: options.textColor, font: { family: monoFont, size: 10.5 }, padding: 8 },
          grid: { display: options.showGridY, color: gridColor, tickLength: 0 },
          grace: options.showDataLabels ? '12%' : '8%'
        }
      }
    };
  }

  private buildBarDatasets(data: any[], labels: string[], datasets: any[], options: ChartRenderOptions) {
    const ctx = this.canvas.getContext('2d');
    const isHorizontal = options.horizontalBars && (options.type === 'bar' || options.type === 'stackedBar');
    const singleSeries = options.yAxisCols.length === 1 && !options.seriesColors?.get(options.yAxisCols[0]);

    options.yAxisCols.forEach((col, seriesPos) => {
      const colorIdx = Math.max(0, options.numericCols.indexOf(col));
      const customColor = options.seriesColors?.get(col);
      const swatch = NEXQL_PRISM[(singleSeries ? 0 : colorIdx + seriesPos) % NEXQL_PRISM.length];

      const bgColor = singleSeries && ctx
        ? data.map((_, i) => makePrismGradient(ctx, i, !isHorizontal))
        : (ctx ? makePrismGradient(ctx, colorIdx + seriesPos, !isHorizontal, customColor) : swatch.top);

      const borderColor = singleSeries
        ? data.map((_, i) => NEXQL_PRISM[i % NEXQL_PRISM.length].stroke)
        : (customColor ? darkenColor(customColor) : swatch.stroke);

      datasets.push({
        label: col,
        data: data.map(row => parseFloat(row[col]) || 0),
        backgroundColor: bgColor,
        borderColor,
        borderWidth: 1,
        borderRadius: isHorizontal
          ? { topRight: 7, bottomRight: 7, topLeft: 2, bottomLeft: 2 }
          : { topLeft: 7, topRight: 7, bottomLeft: 2, bottomRight: 2 },
        borderSkipped: false,
        maxBarThickness: 56,
        barPercentage: 0.62,
        categoryPercentage: 0.72,
      });
    });
  }

  private buildLineDatasets(data: any[], labels: string[], datasets: any[], options: ChartRenderOptions) {
    const lineDash = options.lineStyle === 'dashed' ? [8, 4] : options.lineStyle === 'dotted' ? [2, 2] : [];

    options.yAxisCols.forEach((col, seriesPos) => {
      const colorIdx = Math.max(0, options.numericCols.indexOf(col));
      const swatch = NEXQL_PRISM[(colorIdx + seriesPos) % NEXQL_PRISM.length];
      const lineColor = options.seriesColors?.get(col) || swatch.stroke;

      datasets.push({
        label: col,
        data: data.map(row => parseFloat(row[col]) || 0),
        borderColor: lineColor,
        backgroundColor: 'transparent',
        borderWidth: 2.5,
        borderDash: lineDash,
        tension: options.curveTension ?? 0.35,
        pointRadius: 3.5,
        pointHoverRadius: 6,
        pointStyle: options.pointStyle || 'circle',
        pointBackgroundColor: lineColor,
        pointBorderColor: 'rgba(255, 255, 255, 0.95)',
        pointBorderWidth: 1.5,
      });
    });
  }

  private buildAreaDatasets(data: any[], labels: string[], datasets: any[], options: ChartRenderOptions) {
    const ctx = this.canvas.getContext('2d');

    options.yAxisCols.forEach((col, seriesPos) => {
      const colorIdx = Math.max(0, options.numericCols.indexOf(col));
      const customColor = options.seriesColors?.get(col);
      const swatch = NEXQL_PRISM[(colorIdx + seriesPos) % NEXQL_PRISM.length];
      const lineColor = customColor ? darkenColor(customColor) : swatch.stroke;

      const bgGradient = ctx ? (() => {
        const grad = ctx.createLinearGradient(0, 0, 0, 320);
        grad.addColorStop(0, customColor || swatch.top.replace('0.88)', '0.45)'));
        grad.addColorStop(1, 'rgba(61, 111, 224, 0.02)');
        return grad;
      })() : swatch.bottom;

      datasets.push({
        label: col,
        data: data.map(row => parseFloat(row[col]) || 0),
        borderColor: lineColor,
        backgroundColor: bgGradient,
        fill: true,
        borderWidth: 2.5,
        tension: options.curveTension ?? 0.35,
        pointRadius: 0,
        pointHoverRadius: 5,
        pointBackgroundColor: lineColor,
        pointBorderColor: '#fff',
        pointBorderWidth: 1.5,
      });
    });
  }

  private buildPieDatasets(data: any[], labels: string[], datasets: any[], options: ChartRenderOptions, chartOptions: any) {
    // Aggregate Data Logic
    const aggregatedData = new Map<string, { value: number; count: number }>();
    const isXAxisDate = isDateColumn(options.xAxisCol);

    data.forEach(row => {
      const rawValue = row[options.xAxisCol];
      const sliceLabel = isXAxisDate && rawValue
        ? formatDate(rawValue, options.dateFormat || 'YYYY-MM-DD')
        : String(rawValue ?? 'Unknown');

      const existing = aggregatedData.get(sliceLabel) || { value: 0, count: 0 };

      if (options.selectedPieValueCol) {
        existing.value += parseFloat(row[options.selectedPieValueCol]) || 0;
      }
      existing.count += 1;
      aggregatedData.set(sliceLabel, existing);
    });

    // Filter hidden slices and prepare dataset
    const visibleData: { label: string; value: number; color: string; border: string }[] = [];
    let colorIndex = 0;

    aggregatedData.forEach((val, label) => {
      if (options.hiddenSlices && options.hiddenSlices.has(label)) {
        colorIndex++;
        return;
      }

      const value = options.selectedPieValueCol ? val.value : val.count;
      const fills = getDefaultColors();
      const color = options.sliceColors?.get(label) || fills[colorIndex % fills.length];

      visibleData.push({
        label,
        value,
        color,
        border: darkenColor(color)
      });
      colorIndex++;
    });

    // Update labels array for Pie (since it aggregates)
    labels.length = 0;
    labels.push(...visibleData.map(d => d.label));

    const total = visibleData.reduce((acc, curr) => acc + curr.value, 0);

    datasets.push({
      data: visibleData.map(d => d.value),
      backgroundColor: visibleData.map(d => d.color),
      borderColor: visibleData.map(d => d.border),
      borderWidth: 2,
      hoverOffset: 8
    });

    // Modify Options for Pie
    delete chartOptions.scales; // Pies don't have axis scales

    if (options.type === 'doughnut') {
      chartOptions.cutout = '60%';
    }

    // Custom Legend for Pie
    if (options.showLabels) {
      chartOptions.plugins.legend.display = true;
      chartOptions.plugins.legend.position = 'right';
      chartOptions.plugins.legend.labels.generateLabels = (chart: any) => {
        const d = chart.data;
        if (d.labels.length && d.datasets.length) {
          return d.labels.map((label: string, i: number) => {
            const val = d.datasets[0].data[i] as number;
            const pct = total > 0 ? ((val / total) * 100).toFixed(1) : '0';
            return {
              text: `${label}: ${pct}%`,
              fillStyle: d.datasets[0].backgroundColor[i],
              strokeStyle: d.datasets[0].borderColor[i],
              hidden: false,
              index: i,
              fontColor: options.textColor
            };
          });
        }
        return [];
      };
    }

    // Tooltip Callback for percentage
    chartOptions.plugins.tooltip = {
      callbacks: {
        label: (context: any) => {
          const value = context.raw;
          const percentage = total > 0 ? ((value / total) * 100).toFixed(1) : 0;
          return ` ${context.label}: ${value.toLocaleString()} (${percentage}%)`;
        }
      }
    };
  }

  private createDataLabelsPlugin(options: ChartRenderOptions): any {
    return {
      id: 'customDataLabels',
      afterDatasetsDraw: (chart: Chart) => {
        if (!options.showDataLabels) return;

        const ctx = chart.ctx;
        const totalPoints = chart.data.labels?.length || 0;
        if (totalPoints > 50) return; // Optimize

        const skipInterval = totalPoints > 30 ? 3 : totalPoints > 15 ? 2 : 1;

        chart.data.datasets.forEach((dataset, i) => {
          const meta = chart.getDatasetMeta(i);
          if (!meta.hidden) {
            meta.data.forEach((element: any, index) => {
              if (index % skipInterval !== 0) return;

              const value = dataset.data[index];
              if (value === null || value === undefined) return;

              const borderColor = Array.isArray(dataset.borderColor)
                ? dataset.borderColor[index]
                : dataset.borderColor || options.textColor;

              const position = element.tooltipPosition();
              const type = (chart.config as any).type;
              const yOffset = type === 'bar' ? -5 : -10;

              ctx.save();
              ctx.fillStyle = borderColor as string;
              ctx.font = 'bold 10px sans-serif';
              ctx.textAlign = 'center';
              ctx.textBaseline = 'bottom';

              ctx.fillText(
                typeof value === 'number' ? value.toLocaleString() : String(value),
                position.x,
                position.y + yOffset
              );
              ctx.restore();
            });
          }
        });
      }
    };
  }

  private createBlurPlugin(options: ChartRenderOptions): any {
    return {
      id: 'blurEffect',
      beforeDatasetsDraw: (chart: any) => {
        if (!options.blurEffect) return;
        const ctx = chart.ctx;
        ctx.save();
        ctx.shadowColor = 'rgba(0, 0, 0, 0.5)';
        ctx.shadowBlur = 10;
        ctx.shadowOffsetX = 5;
        ctx.shadowOffsetY = 5;
      },
      afterDatasetsDraw: (chart: any) => {
        if (!options.blurEffect) return;
        chart.ctx.restore();
      },
      beforeDatasetDraw: (chart: any, args: any) => {
        if (!options.blurEffect) return;
        const ctx = chart.ctx;
        const dataset = chart.data.datasets[args.index];
        if (dataset) {
          const color = dataset.borderColor || dataset.backgroundColor;
          ctx.shadowColor = Array.isArray(color) ? color[0] : (color as string);
        }
      }
    };
  }
}
