import {
  createCustomPainter,
  MAX_CUSTOM_PAINT_PAINTER_COMMANDS,
  type CustomPaintColor,
  type CustomPaintFallback,
  type CustomPaintNode,
  type CustomPaintPainter,
  type CustomPaintPainterNode,
  type CustomPaintPathCommand,
  type CustomPaintRect,
  type CustomPaintRegistry,
} from "@sytui/core";

import type { UIPartStyle, UIPartStyles } from "../component-types.ts";
import {
  createChartGeometry,
  createChartLegend,
  DEFAULT_CHART_HEIGHT,
  DEFAULT_CHART_WIDTH,
  type ChartGeometry,
  type ChartGeometryOptions,
  type ChartLegend,
  type ChartRect,
} from "./chart-axes.ts";
import {
  chartTabularFallback,
  decimateChartModel,
  DEFAULT_CHART_DECIMATION_OUTPUT_POINTS,
  scaleChartValue,
  type ChartModel,
  type ChartPoint,
  type ChartSeries,
} from "./chart-model.ts";
import {
  renderChartCells,
  type ChartCellFrame,
  type ChartCellMode,
  type ChartCellRenderOptions,
  type ChartUnicodeProfile,
} from "./chart-cell-renderer.ts";

/** The bounded visual parts emitted by the chart renderer. */
export type ChartPaintPart =
  | "plot"
  | "axes"
  | "ticks"
  | "line"
  | "bar"
  | "area"
  | "legend"
  | "tick-labels";

/** Named style hooks shared by the cell and PaintIR chart paths. */
export type ChartPartStyles = UIPartStyles<
  | "root"
  | "plot"
  | "axes"
  | "axis"
  | "ticks"
  | "tick"
  | "line"
  | "bar"
  | "area"
  | "series"
  | "legend"
  | "summary"
  | "fallback"
>;

/** Numeric paint overrides for the renderer-neutral PaintIR path. */
export interface ChartPaintPalette {
  readonly plot?: CustomPaintColor;
  readonly axes?: CustomPaintColor;
  readonly ticks?: CustomPaintColor;
  readonly line?: CustomPaintColor;
  readonly bar?: CustomPaintColor;
  readonly area?: CustomPaintColor;
  readonly legend?: CustomPaintColor;
  readonly text?: CustomPaintColor;
}

export type ChartRenderMode = ChartCellMode | "paint" | "auto";
export type ChartProfile = ChartUnicodeProfile | "cell" | "paint" | "auto";

export type {
  ChartCellFrame,
  ChartCellMode,
  ChartCellRenderOptions,
  ChartUnicodeProfile,
} from "./chart-cell-renderer.ts";

export { renderChartCells } from "./chart-cell-renderer.ts";
export const renderChart = renderChartCells;
export const renderChartCellFallback = chartTabularFallback;

export interface ChartPaintRendererOptions extends ChartGeometryOptions {
  /** Native registry used to admit each retained PaintIR node. */
  readonly registry?: CustomPaintRegistry;
  /** Root identity used to keep every retained node stable and bounded. */
  readonly id?: string;
  /** Explicit chart bounds; width and height are taken from it when supplied. */
  readonly bounds?: CustomPaintRect | ChartRect;
  /** Only the intersection with each part is submitted as damage. */
  readonly damage?: CustomPaintRect | ChartRect;
  readonly revision?: string;
  readonly palette?: ChartPaintPalette;
  readonly showAxes?: boolean;
  readonly showTicks?: boolean;
  readonly showLegend?: boolean;
  readonly hiddenSeries?: readonly (string | number | bigint)[];
  readonly legendMaxEntries?: number;
  readonly valueSuffix?: string;
  readonly emptyLabel?: string;
  readonly invalidLabel?: string;
  readonly filteredLabel?: string;
  readonly maxRows?: number;
  readonly profile?: ChartProfile;
  readonly forceCell?: boolean;
  readonly partStyles?: ChartPartStyles;
}

export interface ChartPaintPartNode {
  readonly part: ChartPaintPart;
  readonly id: string;
  readonly bounds: CustomPaintRect;
  readonly damage: CustomPaintRect | null;
  readonly node: CustomPaintPainterNode | null;
  readonly fallback: CustomPaintFallback;
  readonly style?: UIPartStyle;
}

export interface ChartPaintRenderResult {
  readonly kind: "chart-paint-render";
  readonly mode: "paint" | "cell";
  readonly model: ChartModel;
  readonly geometry: ChartGeometry;
  readonly legend: ChartLegend;
  readonly parts: readonly ChartPaintPartNode[];
  readonly nodes: readonly CustomPaintNode[];
  readonly cells: ChartCellFrame;
  readonly fallback: string;
  readonly errors: readonly string[];
}

export interface ChartRenderer {
  readonly options: ChartPaintRendererOptions;
  readonly render: (
    model: ChartModel,
    options?: Partial<ChartPaintRendererOptions>,
  ) => ChartPaintRenderResult;
  readonly cells: (model: ChartModel, options?: ChartCellRenderOptions) => ChartCellFrame;
}

const FREEZE = Object.freeze,
  MAX_RENDER_DIMENSION = 32_768;
const DEFAULT_CHART_ID = "chart";
const DEFAULT_REVISION = "0.1";
const DEFAULT_PALETTE: Required<ChartPaintPalette> = FREEZE({
  area: FREEZE({ alpha: 255, blue: 96, green: 96, red: 96 }),
  axes: FREEZE({ alpha: 255, blue: 170, green: 170, red: 170 }),
  bar: FREEZE({ alpha: 255, blue: 220, green: 160, red: 80 }),
  legend: FREEZE({ alpha: 255, blue: 220, green: 220, red: 220 }),
  line: FREEZE({ alpha: 255, blue: 220, green: 220, red: 80 }),
  plot: FREEZE({ alpha: 255, blue: 32, green: 32, red: 32 }),
  text: FREEZE({ alpha: 255, blue: 220, green: 220, red: 220 }),
  ticks: FREEZE({ alpha: 255, blue: 128, green: 128, red: 128 }),
});

export const DEFAULT_CHART_PAINT_PALETTE = DEFAULT_PALETTE;

/** Render retained PaintIR nodes, or the same deterministic cell fallback. */
export function renderChartPaint(
  model: ChartModel,
  options: ChartPaintRendererOptions = {},
): ChartPaintRenderResult {
  const paintPointLimit = Math.min(
    DEFAULT_CHART_DECIMATION_OUTPUT_POINTS,
    Math.floor(MAX_CUSTOM_PAINT_PAINTER_COMMANDS / 5),
  );
  const modelForPaint = model.series.some((series) => series.points.length > paintPointLimit)
    ? decimateChartModel(model, { maxOutputPoints: paintPointLimit })
    : model;
  const bounds = chartBounds(options);
  const geometry = createChartGeometry(modelForPaint, {
    ...options,
    height: bounds.height,
    width: bounds.width,
  });
  const cellOptions: ChartCellRenderOptions = {
    ...options,
    height: bounds.height,
    mode: options.profile === "ascii" || options.profile === "cell" ? "text" : "blocks",
    profile: options.profile === "ascii" ? "ascii" : undefined,
    width: bounds.width,
  };
  const cells = renderChartCells(modelForPaint, cellOptions);
  const legend = createChartLegend(modelForPaint, {
    hiddenSeries: options.hiddenSeries,
    maxEntries: options.legendMaxEntries,
  });
  const hasRenderableData = modelForPaint.series.some((series) => series.validPointCount > 0);
  if (
    options.forceCell === true ||
    options.profile === "cell" ||
    options.registry === undefined ||
    !hasRenderableData
  ) {
    return FREEZE({
      cells,
      errors: FREEZE([]),
      fallback: cells.fallback,
      geometry,
      kind: "chart-paint-render",
      legend,
      mode: "cell",
      model: modelForPaint,
      nodes: FREEZE([]),
      parts: FREEZE([]),
    });
  }
  const built = buildChartPaintParts(modelForPaint, geometry, legend, bounds, options);
  const nodes = built.parts.flatMap((part) => (part.node === null ? [] : [part.node]));
  return FREEZE({
    cells,
    errors: FREEZE(built.errors),
    fallback: cells.fallback,
    geometry,
    kind: "chart-paint-render",
    legend,
    mode: "paint",
    model: modelForPaint,
    nodes: FREEZE(nodes),
    parts: FREEZE(built.parts),
  });
}

export const renderChartPaintIR = renderChartPaint,
  renderChartToPaint = renderChartPaint;
export function renderChartPaintNodes(
  model: ChartModel,
  options: ChartPaintRendererOptions = {},
): readonly CustomPaintNode[] {
  return renderChartPaint(model, options).nodes;
}

/** Keep chart output retained across repeated renders of one model snapshot. */
export function createChartRenderer(options: ChartPaintRendererOptions = {}): ChartRenderer {
  let previousModel: ChartModel | null = null;
  let previousResult: ChartPaintRenderResult | null = null;
  let previousDamageKey: string | null = null;
  return FREEZE({
    cells: (model: ChartModel, cellOptions: ChartCellRenderOptions = {}): ChartCellFrame =>
      renderChartCells(model, {
        ...options,
        ...cellOptions,
        profile: cellProfile(cellOptions.profile ?? options.profile),
      }),
    options: FREEZE({ ...options }),
    render: (
      model: ChartModel,
      renderOptions: Partial<ChartPaintRendererOptions> = {},
    ): ChartPaintRenderResult => {
      const effective = { ...options, ...renderOptions };
      const damageKey = JSON.stringify(effective.damage ?? null);
      if (
        Object.keys(renderOptions).length === 0 &&
        previousModel === model &&
        previousResult !== null &&
        damageKey === previousDamageKey
      )
        return previousResult;
      const result = renderChartPaint(model, effective);
      previousModel = model;
      previousResult = result;
      previousDamageKey = damageKey;
      return result;
    },
  });
}

export const createChartPaintRenderer = createChartRenderer;

function cellProfile(profile: ChartProfile | undefined): ChartUnicodeProfile | undefined {
  return profile === "ascii" ||
    profile === "unicode" ||
    profile === "sytui-unicode-17-narrow-v1" ||
    profile === "sytui-unicode-17-cjk-wide-v1"
    ? profile
    : undefined;
}

interface PaintBuildResult {
  readonly parts: readonly ChartPaintPartNode[];
  readonly errors: readonly string[];
}

function buildChartPaintParts(
  model: ChartModel,
  geometry: ChartGeometry,
  legend: ChartLegend,
  bounds: CustomPaintRect,
  options: ChartPaintRendererOptions,
): PaintBuildResult {
  const palette: Required<ChartPaintPalette> = {
    ...DEFAULT_PALETTE,
    ...options.palette,
  };
  return new ChartPaintBuilder(bounds, geometry, legend, options, palette).build(model);
}

class ChartPaintBuilder {
  readonly #bounds: CustomPaintRect;
  readonly #geometry: ChartGeometry;
  readonly #legend: ChartLegend;
  readonly #options: ChartPaintRendererOptions;
  readonly #palette: Required<ChartPaintPalette>;
  readonly #origin: { readonly x: number; readonly y: number };
  readonly #requestedDamage: CustomPaintRect;
  readonly #plot: CustomPaintRect;
  readonly #root: string;
  readonly #parts: ChartPaintPartNode[] = [];
  readonly #errors: string[] = [];

  constructor(
    bounds: CustomPaintRect,
    geometry: ChartGeometry,
    legend: ChartLegend,
    options: ChartPaintRendererOptions,
    palette: Required<ChartPaintPalette>,
  ) {
    this.#bounds = bounds;
    this.#geometry = geometry;
    this.#legend = legend;
    this.#options = options;
    this.#palette = palette;
    this.#origin = { x: bounds.x, y: bounds.y };
    this.#requestedDamage = options.damage === undefined ? bounds : normalizedRect(options.damage);
    this.#plot = offsetRect(geometry.plot, this.#origin);
    this.#root = boundedPaintId(options.id ?? DEFAULT_CHART_ID);
  }

  build(model: ChartModel): PaintBuildResult {
    this.addSolid("plot", "plot", this.#plot, this.#palette.plot);
    if (this.#options.showAxes !== false)
      this.addPath("axes", "axes", this.#plot, axisCommands(this.#plot), this.#palette.axes);
    if (this.#options.showTicks !== false) {
      this.addPath(
        "ticks",
        "ticks",
        this.#plot,
        tickCommands(this.#geometry, this.#origin),
        this.#palette.ticks,
      );
      this.addText("tick-labels", "x-labels", this.#bounds, tickLabels(this.#geometry.xAxis.ticks));
      this.addText("tick-labels", "y-labels", this.#bounds, tickLabels(this.#geometry.yAxis.ticks));
    }
    this.addSeries(model);
    if (this.#options.showLegend === true && this.#legend.entries.length > 0) {
      const text = this.#legend.entries
        .map((entry) => `${entry.hidden ? "~" : ""}${entry.label}`)
        .join("  ");
      this.addText(
        "legend",
        "legend",
        this.#bounds,
        text,
        textFallback(text, this.#palette.legend),
      );
    }
    return { errors: FREEZE(this.#errors), parts: FREEZE(this.#parts) };
  }

  private addSeries(model: ChartModel): void {
    for (let index = 0; index < model.series.length; index += 1) {
      const series = model.series[index];
      if (series === undefined) continue;
      const sequence = chartPointSequence(series, model, this.#geometry, this.#origin);
      const points = sequence.flatMap((point) => (point === null ? [] : [point]));
      if (series.kind === "line") {
        this.addPath(
          "line",
          `line:${series.id}:${String(index)}`,
          seriesBounds(points, this.#plot),
          lineCommands(sequence),
          this.#palette.line,
        );
      } else if (series.kind === "area") {
        this.addPath(
          "area",
          `area:${series.id}:${String(index)}`,
          this.#plot,
          areaCommands(sequence, this.#plot),
          this.#palette.area,
        );
      } else {
        this.addPath(
          "bar",
          `bar:${series.id}:${String(index)}`,
          this.#plot,
          barCommands(points, this.#plot, model),
          this.#palette.bar,
        );
      }
    }
  }

  private addPath(
    part: ChartPaintPart,
    suffix: string,
    bounds: CustomPaintRect,
    commands: readonly CustomPaintPathCommand[],
    color: CustomPaintColor,
    fallback: CustomPaintFallback = solidFallback(color),
  ): void {
    const damage = damageFor(bounds, this.#requestedDamage);
    const id = boundedPaintId(`${this.#root}:${suffix}`);
    const result = paintPath({
      bounds,
      color,
      commands,
      damage,
      fallback,
      id,
      label: `${this.#options.id ?? DEFAULT_CHART_ID} ${part}`,
      registry: this.#options.registry,
      revision: this.#options.revision ?? DEFAULT_REVISION,
    });
    if (result.error !== undefined) this.#errors.push(result.error);
    this.#parts.push(
      FREEZE({
        bounds,
        damage,
        fallback,
        id,
        node: result.node,
        part,
        style: this.partStyle(part),
      }),
    );
  }

  private addSolid(
    part: ChartPaintPart,
    suffix: string,
    bounds: CustomPaintRect,
    color: CustomPaintColor,
  ): void {
    const damage = damageFor(bounds, this.#requestedDamage);
    const id = boundedPaintId(`${this.#root}:${suffix}`);
    const fallback = solidFallback(color);
    const result = paintSolid({
      bounds,
      color,
      damage,
      fallback,
      id,
      label: `${this.#options.id ?? DEFAULT_CHART_ID} ${part}`,
      registry: this.#options.registry,
      revision: this.#options.revision ?? DEFAULT_REVISION,
    });
    if (result.error !== undefined) this.#errors.push(result.error);
    this.#parts.push(
      FREEZE({
        bounds,
        damage,
        fallback,
        id,
        node: result.node,
        part,
        style: this.partStyle(part),
      }),
    );
  }

  private addText(
    part: ChartPaintPart,
    suffix: string,
    bounds: CustomPaintRect,
    text: string,
    fallback: CustomPaintFallback = textFallback(text, this.#palette.text),
  ): void {
    const boundedText = text.slice(0, 4_096);
    if (boundedText.length === 0) return;
    const damage = damageFor(bounds, this.#requestedDamage);
    const id = boundedPaintId(`${this.#root}:${suffix}`);
    const result = paintText({
      bounds,
      damage,
      fallback,
      id,
      label: `${this.#options.id ?? DEFAULT_CHART_ID} ${part}`,
      registry: this.#options.registry,
      revision: this.#options.revision ?? DEFAULT_REVISION,
      text: boundedText,
    });
    if (result.error !== undefined) this.#errors.push(result.error);
    this.#parts.push(
      FREEZE({
        bounds,
        damage,
        fallback,
        id,
        node: result.node,
        part,
        style: this.partStyle(part),
      }),
    );
  }

  private partStyle(part: ChartPaintPart): UIPartStyle | undefined {
    const styles = this.#options.partStyles;
    if (styles === undefined) return undefined;
    if (part === "tick-labels") return undefined;
    return (
      styles[part] ??
      (part === "line" || part === "bar" || part === "area" ? styles.series : undefined)
    );
  }
}

interface PaintInput {
  readonly bounds: CustomPaintRect;
  readonly damage: CustomPaintRect | null;
  readonly fallback: CustomPaintFallback;
  readonly id: string;
  readonly label: string;
  readonly registry: CustomPaintRegistry | undefined;
  readonly revision: string;
}

interface PathPaintInput extends PaintInput {
  readonly color: CustomPaintColor;
  readonly commands: readonly CustomPaintPathCommand[];
}

interface SolidPaintInput extends PaintInput {
  readonly color: CustomPaintColor;
}

interface TextPaintInput extends PaintInput {
  readonly text: string;
}

interface PaintOutput {
  readonly node: CustomPaintPainterNode | null;
  readonly error?: string;
}

function paintPath(input: PathPaintInput): PaintOutput {
  if (input.damage === null || input.commands.length === 0) return { node: null };
  try {
    const painter = createPainter(input, "path");
    painter.fillPath(input.commands, input.color);
    return painterNode(painter);
  } catch (cause: unknown) {
    return { error: errorText(cause), node: null };
  }
}

function paintSolid(input: SolidPaintInput): PaintOutput {
  if (input.damage === null) return { node: null };
  try {
    const painter = createPainter(input, "solid");
    painter.solid(input.color);
    return painterNode(painter);
  } catch (cause: unknown) {
    return { error: errorText(cause), node: null };
  }
}

function paintText(input: TextPaintInput): PaintOutput {
  if (input.damage === null || input.text.length === 0) return { node: null };
  try {
    const painter = createPainter(input, "text");
    painter.drawText(input.text);
    return painterNode(painter);
  } catch (cause: unknown) {
    return { error: errorText(cause), node: null };
  }
}

function createPainter(input: PaintInput, payload: "path" | "text" | "solid"): CustomPaintPainter {
  if (input.registry === undefined) throw new TypeError("chart PaintIR registry was unavailable");
  return createCustomPainter({
    bounds: input.bounds,
    damage: input.damage ?? input.bounds,
    fallback: input.fallback,
    id: input.id,
    payload,
    registry: input.registry,
    revision: input.revision,
    semantics: { label: input.label, role: "graphic" },
  });
}

function painterNode(painter: CustomPaintPainter): PaintOutput {
  const result = painter.paint();
  return result.ok ? { node: result.value } : { error: result.error.code, node: null };
}

function chartBounds(options: ChartPaintRendererOptions): CustomPaintRect {
  if (options.bounds !== undefined) return normalizedRect(options.bounds);
  return {
    height: boundedDimension(options.height ?? options.rows ?? DEFAULT_CHART_HEIGHT),
    width: boundedDimension(options.width ?? options.columns ?? DEFAULT_CHART_WIDTH),
    x: 0,
    y: 0,
  };
}

function normalizedRect(value: CustomPaintRect | ChartRect): CustomPaintRect {
  const source =
    value !== null && typeof value === "object" && "x" in value
      ? value
      : value !== null && typeof value === "object" && "left" in value
        ? { height: value.height, width: value.width, x: value.left, y: value.top }
        : { height: 1, width: 1, x: 0, y: 0 };
  const width = boundedDimension(source.width);
  const height = boundedDimension(source.height);
  const requestedX = Number.isSafeInteger(source.x) ? source.x : 0;
  const requestedY = Number.isSafeInteger(source.y) ? source.y : 0;
  const x = Math.max(-MAX_RENDER_DIMENSION, Math.min(MAX_RENDER_DIMENSION - width, requestedX));
  const y = Math.max(-MAX_RENDER_DIMENSION, Math.min(MAX_RENDER_DIMENSION - height, requestedY));
  return { height, width, x, y };
}

function boundedDimension(value: number | undefined): number {
  return typeof value === "number" && Number.isSafeInteger(value)
    ? Math.max(1, Math.min(MAX_RENDER_DIMENSION, value))
    : 1;
}

function offsetRect(
  rect: {
    readonly left: number;
    readonly top: number;
    readonly width: number;
    readonly height: number;
  },
  origin: { readonly x: number; readonly y: number },
): CustomPaintRect {
  return {
    height: rect.height,
    width: rect.width,
    x: origin.x + rect.left,
    y: origin.y + rect.top,
  };
}

function damageFor(bounds: CustomPaintRect, damage: CustomPaintRect): CustomPaintRect | null {
  const left = Math.max(bounds.x, damage.x);
  const top = Math.max(bounds.y, damage.y);
  const right = Math.min(bounds.x + bounds.width, damage.x + damage.width);
  const bottom = Math.min(bounds.y + bounds.height, damage.y + damage.height);
  return right <= left || bottom <= top
    ? null
    : { height: bottom - top, width: right - left, x: left, y: top };
}

function chartPointSequence(
  series: ChartSeries,
  model: ChartModel,
  geometry: ChartGeometry,
  origin: { readonly x: number; readonly y: number },
): readonly (Point | null)[] {
  return series.points.map((point) => chartPoint(point, model, geometry, origin));
}

interface Point {
  readonly x: number;
  readonly y: number;
  readonly value: number;
}

function chartPoint(
  point: ChartPoint,
  model: ChartModel,
  geometry: ChartGeometry,
  origin: { readonly x: number; readonly y: number },
): Point | null {
  if (point.state !== "valid" || point.x === null || point.value === null) return null;
  const xRatio = scaleChartValue(point.x, model.scales.x);
  const yRatio = scaleChartValue(point.value, model.scales.y);
  if (xRatio === null || yRatio === null) return null;
  return {
    value: point.value,
    x: origin.x + geometry.plot.left + Math.round(xRatio * (geometry.plot.width - 1)),
    y: origin.y + geometry.plot.top + Math.round((1 - yRatio) * (geometry.plot.height - 1)),
  };
}

function seriesBounds(points: readonly Point[], plot: CustomPaintRect): CustomPaintRect {
  if (points.length === 0) return plot;
  const left = Math.max(plot.x, Math.min(...points.map((point) => point.x)));
  const right = Math.min(plot.x + plot.width - 1, Math.max(...points.map((point) => point.x)));
  const top = Math.max(plot.y, Math.min(...points.map((point) => point.y)));
  const bottom = Math.min(plot.y + plot.height - 1, Math.max(...points.map((point) => point.y)));
  return {
    height: Math.max(1, bottom - top + 1),
    width: Math.max(1, right - left + 1),
    x: left,
    y: top,
  };
}

function axisCommands(plot: CustomPaintRect): readonly CustomPaintPathCommand[] {
  return [
    { kind: "move-to", point: { x: plot.x, y: plot.y + plot.height - 1 } },
    { kind: "line-to", point: { x: plot.x + plot.width - 1, y: plot.y + plot.height - 1 } },
    { kind: "move-to", point: { x: plot.x, y: plot.y } },
    { kind: "line-to", point: { x: plot.x, y: plot.y + plot.height - 1 } },
  ];
}

function tickCommands(
  geometry: ChartGeometry,
  origin: { readonly x: number; readonly y: number },
): readonly CustomPaintPathCommand[] {
  const plot = offsetRect(geometry.plot, origin);
  const commands: CustomPaintPathCommand[] = [];
  for (const tick of geometry.xAxis.ticks) {
    if (!tick.visible) continue;
    const x = plot.x + tick.position;
    commands.push(
      { kind: "move-to", point: { x, y: plot.y + plot.height - 1 } },
      { kind: "line-to", point: { x, y: Math.max(plot.y, plot.y + plot.height - 2) } },
    );
  }
  for (const tick of geometry.yAxis.ticks) {
    if (!tick.visible) continue;
    const y = plot.y + tick.position;
    commands.push(
      { kind: "move-to", point: { x: plot.x, y } },
      { kind: "line-to", point: { x: Math.min(plot.x + plot.width - 1, plot.x + 1), y } },
    );
  }
  return commands;
}

function lineCommands(points: readonly (Point | null)[]): readonly CustomPaintPathCommand[] {
  const commands: CustomPaintPathCommand[] = [];
  let connected = false;
  for (const point of points) {
    if (point === null) {
      connected = false;
      continue;
    }
    commands.push(connected ? { kind: "line-to", point } : { kind: "move-to", point });
    connected = true;
  }
  if (commands.some((command) => command.kind === "line-to")) return commands;
  return points.flatMap((point) =>
    point === null
      ? []
      : [
          { kind: "move-to", point },
          { kind: "line-to", point },
        ],
  );
}

function areaCommands(
  points: readonly (Point | null)[],
  plot: CustomPaintRect,
): readonly CustomPaintPathCommand[] {
  const commands: CustomPaintPathCommand[] = [];
  let segment: Point[] = [];
  const flush = (): void => {
    if (segment.length < 2) {
      segment = [];
      return;
    }
    const first = segment[0];
    const last = segment.at(-1);
    if (first === undefined || last === undefined) {
      segment = [];
      return;
    }
    commands.push(
      { kind: "move-to", point: first },
      ...segment
        .slice(1)
        .map((point) => ({ kind: "line-to", point }) satisfies CustomPaintPathCommand),
      { kind: "line-to", point: { x: last.x, y: plot.y + plot.height - 1 } },
      { kind: "line-to", point: { x: first.x, y: plot.y + plot.height - 1 } },
      { kind: "close" },
    );
    segment = [];
  };
  for (const point of points) {
    if (point === null) flush();
    else segment.push(point);
  }
  flush();
  return commands;
}

/* Missing samples stay as segment breaks; the public model never invents data. */
function barCommands(
  points: readonly Point[],
  plot: CustomPaintRect,
  model: ChartModel,
): readonly CustomPaintPathCommand[] {
  if (points.length === 0) return [];
  const baseline = scaleChartValue(0, model.scales.y);
  const baselineY =
    baseline === null
      ? plot.y + plot.height - 1
      : plot.y + Math.round((1 - baseline) * (plot.height - 1));
  const width = Math.max(1, Math.floor(plot.width / Math.max(1, points.length * 2)));
  const commands: CustomPaintPathCommand[] = [];
  for (const point of points) {
    const left = Math.max(plot.x, point.x - Math.floor(width / 2));
    const right = Math.min(plot.x + plot.width - 1, left + width - 1);
    const top = Math.min(point.y, baselineY);
    const bottom = Math.max(point.y, baselineY);
    commands.push(
      { kind: "move-to", point: { x: left, y: top } },
      { kind: "line-to", point: { x: right, y: top } },
      { kind: "line-to", point: { x: right, y: bottom } },
      { kind: "line-to", point: { x: left, y: bottom } },
      { kind: "close" },
    );
  }
  return commands;
}

function tickLabels(
  ticks: readonly { readonly label: string; readonly visible: boolean }[],
): string {
  return ticks
    .filter((tick) => tick.visible)
    .map((tick) => tick.label)
    .join(" ")
    .slice(0, 4_096);
}

function solidFallback(color: CustomPaintColor): CustomPaintFallback {
  return FREEZE({ cell: FREEZE({ color: FREEZE({ ...color }), kind: "solid" }), kind: "cell" });
}

function textFallback(text: string, color: CustomPaintColor): CustomPaintFallback {
  return FREEZE({
    cell: FREEZE({
      background: FREEZE({ alpha: 255, blue: 0, green: 0, red: 0 }),
      foreground: FREEZE({ ...color }),
      kind: "text",
      text: text.slice(0, 4_096),
    }),
    kind: "cell",
  });
}

function boundedPaintId(value: string): string {
  const safe = value.replace(/[^A-Za-z0-9@._:+/-]/gu, "-");
  return safe.length <= 96 ? safe : `${safe.slice(0, 87)}-${hashText(safe)}`;
}

function hashText(value: string): string {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1)
    hash = Math.imul(hash ^ value.charCodeAt(index), 16777619);
  return (hash >>> 0).toString(36);
}

const errorText = (cause: unknown): string =>
  cause instanceof Error ? cause.message : "chart PaintIR admission failed";
