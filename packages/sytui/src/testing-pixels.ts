/**
 * What Kitty graphics draws, for tests and pictures. `capture` runs an app module in a private
 * pseudo-terminal that answers like Kitty, so the application takes the same route as on a real
 * one, and reads back the cells and the placed images. No terminal of the caller is touched.
 *
 * @packageDocumentation
 * @beta
 */
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createConnection, createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";
import { createElement, isValidElement, type FunctionComponent } from "react";
import { processEnvironment } from "./env/env.ts";
import { run, type SytuiHandle } from "./react-app.ts";
import { isFunction, isRecord } from "./runtime/guards.ts";
import { followedScreen, whenScreenSettled } from "./settled.ts";
import { encodePng } from "./components/shared/png.ts";
import { cssColor } from "./testing-export.ts";
import { decodeRgbaUploads, replayGraphics, type LivePlacement } from "./testing-kitty-model.ts";
import { createProbeResponder } from "./testing-kitty-responder.ts";
import {
  createVirtualScreen,
  type VirtualCell,
  type VirtualScreenSnapshot,
} from "./testing-virtual-screen.ts";
import { waitFor } from "./testing-wait.ts";

export type { VirtualCell as TerminalCell } from "./testing-virtual-screen.ts";

/**
 * An image on the screen, as the terminal shows it.
 */
export interface CapturedImage {
  /** The first cell it stands in, from 0. */
  readonly column: number;
  readonly row: number;
  /** Where in that cell it starts, in pixels. */
  readonly offsetX: number;
  readonly offsetY: number;
  /** The pixels it covers on the screen. */
  readonly width: number;
  readonly height: number;
  /** Its stacking order; below zero it lies under the text. */
  readonly z: number;
  /** The part of the upload it shows, `sourceWidth` x `sourceHeight` RGBA pixels. */
  readonly rgba: Uint8Array;
  readonly sourceWidth: number;
  readonly sourceHeight: number;
}

export interface CapturedScreen {
  readonly columns: number;
  readonly rows: number;
  readonly cellWidth: number;
  readonly cellHeight: number;
  readonly cells: VirtualScreenSnapshot["cells"];
  readonly cursor: VirtualScreenSnapshot["cursor"];
  readonly images: readonly CapturedImage[];
}

/** The part of `node-pty` a capture uses. */
export interface PseudoTerminalModule {
  spawn(
    file: string,
    args: string[],
    options: {
      cols: number;
      rows: number;
      name: string;
      cwd: string;
      env: Record<string, string | undefined>;
    },
  ): {
    write(data: string): void;
    resize(columns: number, rows: number): void;
    kill(signal?: string): void;
    onData(listener: (data: string) => void): unknown;
    onExit(listener: () => void): unknown;
  };
}

export interface CaptureOptions {
  /** Terminal width in cells. Default 80. */
  readonly columns?: number;
  /** Terminal height in rows. Default 24. */
  readonly rows?: number;
  /** The cell size the terminal reports, in pixels. Default 8 x 16. */
  readonly cell?: Readonly<{ width: number; height: number }>;
  /** Added to the environment of the captured process. */
  readonly env?: Readonly<Record<string, string>>;
  /** Arguments of `node` before the program, such as `["--import", "tsx"]` for a `.tsx` entry. */
  readonly nodeArguments?: readonly string[];
  /** The `node-pty` to use; by default the installed one. */
  readonly pty?: PseudoTerminalModule;
}

export interface CaptureSession {
  /** Type `input` (keys and mouse reports as a terminal sends them), then wait as `settled` does. */
  input(input: string): Promise<void>;
  /** Change the terminal's size, then wait as `settled` does. */
  resize(columns: number, rows: number): Promise<void>;
  /**
   * Resolves once the application handled what it was sent and the screen shows its final frame:
   * pictures proven, the whole screen painted and no upload outstanding. It waits for no fixed time.
   * An animation that never ends keeps it waiting.
   */
  settled(): Promise<void>;
  /** The screen as of the last resolved call. */
  screen(): CapturedScreen;
  /** That screen as an SVG document: backgrounds, images and the text left in cells. */
  renderToSvg(): string;
  /** End the application and its terminal. Idempotent. */
  close(): Promise<void>;
}

const SENTINEL = "\u001b[24~";
const SENTINEL_KEY = "F12";
// A lone ESC byte waits for the rest of a sequence; the keyboard protocol's Escape does not.
const ESCAPE_KEY = "\u001b[27u";
const MARKER = new RegExp(String.raw`\u001b\]9;sytui-capture:\d+:([A-Za-z0-9+/=]*)\u0007`, "gu");
/** What would keep the application on cells, or tie it to the caller's terminal. */
const DROPPED_VARIABLES: ReadonlySet<string> = new Set([
  "NO_COLOR",
  "TMUX",
  "ZELLIJ",
  "STY",
  "MOSH_CONNECTION",
  "MOSH_IP",
  "MOSH_PORT",
  "REX_BLOCK",
  "REX_SERVER",
  "REX_SESSION",
  "SYTUI_SETTLED_FD",
]);

function isPtyModule(module: unknown): module is PseudoTerminalModule {
  return isRecord(module) && isFunction(module.spawn);
}

async function installedPty(): Promise<PseudoTerminalModule> {
  const name = "node-pty";
  try {
    const module: unknown = await import(name);
    if (!isPtyModule(module)) throw new Error("node-pty exports no spawn");
    return module;
  } catch (cause: unknown) {
    throw new Error("capture needs the optional package node-pty: install it beside SyTUI", {
      cause,
    });
  }
}

function imageOf(
  placement: LivePlacement,
  uploads: ReturnType<typeof decodeRgbaUploads>,
  cell: Readonly<{ width: number; height: number }>,
): CapturedImage {
  const upload = uploads.get(placement.id ?? "");
  if (upload === undefined) {
    throw new Error(
      `capture: image ${String(placement.id)} is placed but was not uploaded as RGBA`,
    );
  }
  const { x, y } = placement.source;
  const sourceWidth = placement.source.width || upload.width - x;
  const sourceHeight = placement.source.height || upload.height - y;
  let { rgba } = upload;
  if (sourceWidth !== upload.width || sourceHeight !== upload.height) {
    const part = Buffer.alloc(sourceWidth * sourceHeight * 4);
    for (let line = 0; line < sourceHeight; line += 1) {
      const start = ((y + line) * upload.width + x) * 4;
      upload.rgba.copy(part, line * sourceWidth * 4, start, start + sourceWidth * 4);
    }
    rgba = part;
  }
  return {
    column: (placement.col ?? 1) - 1,
    row: (placement.row ?? 1) - 1,
    offsetX: placement.offset.x,
    offsetY: placement.offset.y,
    width: placement.c === 0 ? sourceWidth : placement.c * cell.width,
    height: placement.r === 0 ? sourceHeight : placement.r * cell.height,
    z: placement.z,
    rgba,
    sourceWidth,
    sourceHeight,
  };
}

/** The captured process behind its terminal: what it wrote, and one command at a time to it. */
interface Peer {
  /** The output up to the end of the last answered command. */
  readonly output: () => string;
  readonly write: (input: string) => void;
  readonly command: (fields: Readonly<Record<string, unknown>>) => Promise<void>;
  readonly resize: (columns: number, rows: number) => void;
  readonly close: () => Promise<void>;
}

async function openPeer(
  entry: string,
  size: Readonly<{ columns: number; rows: number }>,
  cell: Readonly<{ width: number; height: number }>,
  options: CaptureOptions,
): Promise<Peer> {
  const pty = options.pty ?? (await installedPty());
  const directory = await mkdtemp(join(tmpdir(), "sytui-capture-"));
  const socketPath = join(directory, "control.sock");
  const server = createServer();
  const connected = Promise.withResolvers<Socket>();
  server.once("connection", connected.resolve);
  server.listen(socketPath);
  await once(server, "listening");

  const responder = createProbeResponder({
    cols: size.columns,
    rows: size.rows,
    cellPixelWidth: cell.width,
    cellPixelHeight: cell.height,
  });
  let output = "";
  let scanned = 0;
  let acknowledged = 0;
  let exited = false;
  const ready = Promise.withResolvers<void>();
  let waiting: PromiseWithResolvers<void> | null = ready;
  const answer = (failure: string | null): void => {
    if (failure === null) waiting?.resolve();
    else
      waiting?.reject(new Error(`${failure}; output tail: ${JSON.stringify(output.slice(-400))}`));
    waiting = null;
  };

  const env = Object.fromEntries(
    Object.entries({
      ...processEnvironment(),
      ...options.env,
      TERM: "xterm-kitty",
      COLORTERM: "truecolor",
    }).filter(([name]) => !DROPPED_VARIABLES.has(name)),
  );
  const served = JSON.stringify([socketPath, entry]).slice(1, -1);
  const program = `await (await import(${JSON.stringify(import.meta.url)})).serveCapture(${served})`;
  const terminal = pty.spawn(
    process.execPath,
    [...(options.nodeArguments ?? []), "--input-type=module", "-e", program],
    { cols: size.columns, rows: size.rows, cwd: process.cwd(), name: "xterm-kitty", env },
  );
  terminal.onData((data) => {
    output += data;
    const reply = responder.feed(data);
    if (reply !== "") terminal.write(reply);
    MARKER.lastIndex = scanned;
    const marker = MARKER.exec(output);
    if (marker === null) return;
    scanned = marker.index + marker[0].length;
    acknowledged = marker.index;
    const failure = Buffer.from(marker[1] ?? "", "base64").toString();
    answer(failure === "" ? null : `capture: ${failure}`);
  });
  terminal.onExit(() => {
    exited = true;
    connected.reject(new Error(`capture: the application exited: ${output.slice(-400)}`));
    answer("capture: the application exited");
  });

  let socket: Socket | null = null;
  let closing: Promise<void> | null = null;
  const close = (): Promise<void> => {
    closing ??= (async () => {
      socket?.destroy();
      if (!exited) terminal.kill();
      server.close();
      await rm(directory, { recursive: true, force: true });
    })();
    return closing;
  };
  try {
    socket = await connected.promise;
    await ready.promise;
  } catch (cause: unknown) {
    await close();
    throw cause;
  }

  return {
    output: () => output.slice(0, acknowledged),
    write: (input) => terminal.write(input),
    command: async (fields) => {
      if (exited || closing !== null) throw new Error("capture: the application is gone");
      if (waiting !== null) throw new Error("capture: await one call before the next");
      waiting = Promise.withResolvers<void>();
      const { promise } = waiting;
      socket?.write(`${JSON.stringify(fields)}\n`);
      await promise;
    },
    resize: (columns, rows) => {
      responder.resize(columns, rows);
      terminal.resize(columns, rows);
    },
    close,
  };
}

/** Run the app module `entry`, which exports its component as `App`, and capture it. */
export async function capture(
  entry: string | URL,
  options: CaptureOptions = {},
): Promise<CaptureSession> {
  if (process.platform === "win32") {
    throw new Error("capture needs a POSIX pseudo-terminal; it does not run on Windows");
  }
  const cell = options.cell ?? { width: 8, height: 16 };
  let size = { columns: options.columns ?? 80, rows: options.rows ?? 24 };
  const url = entry instanceof URL ? entry.href : pathToFileURL(resolve(entry)).href;
  const peer = await openPeer(url, size, cell, options);

  let sentinels = 0;
  // The terminal state is replayed once: each reading feeds it only what was written since.
  let grid = createVirtualScreen(size.columns, size.rows);
  let replayed = 0;
  const screen = (): CapturedScreen => {
    const output = peer.output();
    grid.apply(Buffer.from(output.slice(replayed)));
    replayed = output.length;
    const graphics = replayGraphics(output);
    const problems = [...graphics.violations, ...graphics.unmodelled];
    if (problems.length > 0) throw new Error(`capture: ${problems.join("; ")}`);
    const uploads = decodeRgbaUploads(output);
    const { cells, cursor } = grid.snapshot();
    return {
      ...size,
      cellWidth: cell.width,
      cellHeight: cell.height,
      cells,
      cursor,
      images: graphics.livePlacements
        .map((placement) => imageOf(placement, uploads, cell))
        .toSorted((a, b) => a.z - b.z || a.row - b.row || a.column - b.column),
    };
  };

  return Object.freeze({
    async input(input: string) {
      if (input === "") return;
      peer.write(input === "\u001b" ? ESCAPE_KEY : input);
      // A key sent before the focus move of the one before it is committed goes astray.
      await peer.command({ op: "routed" });
      peer.write(SENTINEL);
      sentinels += 1;
      await peer.command({ op: "input", sentinels });
    },
    async resize(columns: number, rows: number) {
      // What was written for the old size is replayed on it first.
      screen();
      size = { columns, rows };
      grid = createVirtualScreen(columns, rows);
      peer.resize(columns, rows);
      await peer.command({ op: "resize", columns, rows });
    },
    settled: () => peer.command({ op: "settle" }),
    screen,
    renderToSvg: () => screenSvg(screen()),
    close: peer.close,
  });
}

const isComponent = (value: unknown): value is FunctionComponent => isFunction(value);

interface Command {
  readonly op: unknown;
  readonly sentinels: number;
  readonly columns: unknown;
  readonly rows: unknown;
}

function parseCommand(line: string): Command {
  const value: unknown = JSON.parse(line);
  if (!isRecord(value)) throw new Error(`capture: not a command: ${line}`);
  const { op, sentinels, columns, rows } = value;
  return { op, sentinels: typeof sentinels === "number" ? sentinels : 0, columns, rows };
}

/** Publish the present state again, since a focus or pointer change is painted by a later frame. */
async function publishAgain(): Promise<void> {
  const { app } = followedScreen();
  if (app === null) throw new Error("the application drew nothing: is standard output a terminal?");
  await whenScreenSettled(app);
  await app.invalidate();
  await whenScreenSettled(app);
}

/** As `publishAgain`; an application that failed reports why, not what was refused after it. */
async function present(handle: SytuiHandle): Promise<void> {
  try {
    await publishAgain();
  } catch (cause: unknown) {
    handle.exit();
    await handle.waitUntilExit();
    throw cause;
  }
}

/**
 * The captured process's side: run the entry module and answer the commands of `capture`.
 * Public only so that the program `capture` starts can reach it.
 */
export async function serveCapture(socketPath: string, entry: string): Promise<void> {
  const socket = createConnection(socketPath);
  socket.on("close", () => process.exit(0));
  let sequence = 0;
  // Written after the frame on the same terminal, so it closes what belongs to one command.
  const answer = async (work: () => Promise<void>): Promise<void> => {
    let failure = "";
    try {
      await work();
    } catch (cause: unknown) {
      failure = cause instanceof Error ? (cause.stack ?? cause.message) : String(cause);
    }
    sequence += 1;
    process.stdout.write(
      `\u001b]9;sytui-capture:${String(sequence)}:${Buffer.from(failure).toString("base64")}\u0007`,
    );
  };
  let sentinels = 0;
  let reads = 0;
  let readsSeen = 0;
  let handle: SytuiHandle | undefined;
  await answer(async () => {
    const module: unknown = await import(entry);
    const root = isRecord(module) ? module.App : undefined;
    if (!isValidElement(root) && !isComponent(root)) {
      throw new Error(`${entry} exports no component or element named App`);
    }
    handle = run(isValidElement(root) ? root : createElement(root), {
      interactionOptions: {
        onKey: (event) => {
          if (event.key !== SENTINEL_KEY) return false;
          sentinels += 1;
          return true;
        },
      },
      advanced: {
        externalOutputMode: "passthrough",
        onRead: ({ events }) => {
          const scripted = events.some(
            (event) =>
              event.type === "mouse" ||
              event.type === "text" ||
              event.type === "paste" ||
              (event.type === "key" && event.key !== SENTINEL_KEY),
          );
          if (scripted) reads += 1;
        },
      },
    });
    await present(handle);
    const observed = followedScreen().observe();
    if (observed?.renderBackend !== "kitty") {
      const reason = observed?.graphicsLossReason ?? "the graphics replies were not proven";
      throw new Error(`the application settled on cells: ${reason}`);
    }
  });
  for await (const line of createInterface({ input: socket })) {
    const command = parseCommand(line);
    await answer(async () => {
      if (command.op === "routed") {
        await waitFor(() => {
          if (reads === readsSeen) throw new Error("the application read no input");
        });
        readsSeen = reads;
      } else if (command.op === "input") {
        await waitFor(() => {
          if (sentinels < command.sentinels) throw new Error("input is still unread");
        });
      } else if (command.op === "resize") {
        await waitFor(() => {
          if (process.stdout.columns !== command.columns || process.stdout.rows !== command.rows) {
            throw new Error("the new size did not arrive");
          }
        });
      }
      if (handle !== undefined) await present(handle);
    });
  }
}

const RGB = /^rgb\((\d+),(\d+),(\d+)\)$/u;

function channels(color: string): [number, number, number] {
  const rgb = RGB.exec(color);
  if (rgb !== null) return [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])];
  const value = Number.parseInt(color.slice(1), 16);
  return [(value >> 16) & 255, (value >> 8) & 255, value & 255];
}

/** The colours a cell is painted with; the terminal's own are black ground and white ink. */
function colorsOf(cell: VirtualCell): Readonly<{ foreground: string; background: string }> {
  const foreground = cssColor(cell.foreground) ?? "#ffffff";
  const background = cssColor(cell.background) ?? "#000000";
  return cell.inverse
    ? { foreground: background, background: foreground }
    : { foreground, background };
}

/** Backgrounds and images composed to RGB; the glyphs of cells are compared as text instead. */
function compose(screen: CapturedScreen): Uint8Array {
  const width = screen.columns * screen.cellWidth;
  const height = screen.rows * screen.cellHeight;
  const pixels = new Uint8Array(width * height * 3);
  screen.cells.forEach((line, row) => {
    line.forEach((cell, column) => {
      const color = channels(colorsOf(cell).background);
      for (let y = row * screen.cellHeight; y < (row + 1) * screen.cellHeight; y += 1) {
        for (let x = column * screen.cellWidth; x < (column + 1) * screen.cellWidth; x += 1) {
          pixels.set(color, (y * width + x) * 3);
        }
      }
    });
  });
  for (const image of screen.images) {
    const left = image.column * screen.cellWidth + image.offsetX;
    const top = image.row * screen.cellHeight + image.offsetY;
    for (let y = Math.max(0, top); y < Math.min(height, top + image.height); y += 1) {
      const sourceY = Math.floor(((y - top) * image.sourceHeight) / image.height);
      for (let x = Math.max(0, left); x < Math.min(width, left + image.width); x += 1) {
        const sourceX = Math.floor(((x - left) * image.sourceWidth) / image.width);
        const from = (sourceY * image.sourceWidth + sourceX) * 4;
        const alpha = image.rgba[from + 3] ?? 0;
        if (alpha === 0) continue;
        const to = (y * width + x) * 3;
        for (let channel = 0; channel < 3; channel += 1) {
          const over = image.rgba[from + channel] ?? 0;
          const under = pixels[to + channel] ?? 0;
          pixels[to + channel] = Math.round((over * alpha + under * (255 - alpha)) / 255);
        }
      }
    }
  }
  return pixels;
}

/** A screen as plain JSON, to store beside a test. */
export interface PixelGolden {
  readonly columns: number;
  readonly rows: number;
  readonly cellWidth: number;
  readonly cellHeight: number;
  /** Per row and cell: the character, its colours and attributes. */
  readonly cells: readonly (readonly string[])[];
  /** Per row and cell: a digest of the pixels of its backgrounds and images. */
  readonly pixels: readonly (readonly string[])[];
}

export function pixelGolden(screen: CapturedScreen): PixelGolden {
  const composed = compose(screen);
  const stride = screen.columns * screen.cellWidth * 3;
  const digest = (column: number, row: number): string => {
    const hash = createHash("sha256");
    for (let line = 0; line < screen.cellHeight; line += 1) {
      const start = (row * screen.cellHeight + line) * stride + column * screen.cellWidth * 3;
      hash.update(composed.subarray(start, start + screen.cellWidth * 3));
    }
    return hash.digest("hex").slice(0, 16);
  };
  return {
    columns: screen.columns,
    rows: screen.rows,
    cellWidth: screen.cellWidth,
    cellHeight: screen.cellHeight,
    cells: screen.cells.map((line) =>
      line.map((cell) => {
        const { foreground, background } = colorsOf(cell);
        const attributes = [
          cell.bold ? "bold" : "",
          cell.dim ? "dim" : "",
          cell.italic ? "italic" : "",
          cell.underline ? "underline" : "",
        ]
          .filter((attribute) => attribute !== "")
          .join(" ");
        // A blank shows no ink.
        const ink = cell.text.trim() === "" ? "" : `${foreground} ${attributes}`.trimEnd();
        return `${cell.text}|${ink}|${background}`;
      }),
    ),
    pixels: screen.cells.map((line, row) => line.map((_, column) => digest(column, row))),
  };
}

export interface PixelDifference {
  readonly column: number;
  readonly row: number;
  /** Whether the character and its style, or the pixels behind and over it, differ. */
  readonly differs: "cell" | "pixels";
  readonly actual: string;
  readonly expected: string;
}

/** The cells that differ, with no tolerance. Screens of different sizes are an error. */
export function diffPixels(actual: PixelGolden, expected: PixelGolden): PixelDifference[] {
  for (const key of ["columns", "rows", "cellWidth", "cellHeight"] as const) {
    if (actual[key] !== expected[key]) {
      throw new Error(`diffPixels: ${key} is ${String(actual[key])}, not ${String(expected[key])}`);
    }
  }
  const differences: PixelDifference[] = [];
  for (let row = 0; row < actual.rows; row += 1) {
    for (let column = 0; column < actual.columns; column += 1) {
      for (const [differs, part] of [
        ["cell", "cells"],
        ["pixels", "pixels"],
      ] as const) {
        const now = actual[part][row]?.[column] ?? "";
        const stored = expected[part][row]?.[column] ?? "";
        if (now !== stored) {
          differences.push({ column, row, differs, actual: now, expected: stored });
        }
      }
    }
  }
  return differences;
}

const escapeXml = (text: string): string =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

function svgImage(screen: CapturedScreen, image: CapturedImage): string {
  const png = encodePng(image.sourceWidth, image.sourceHeight, image.rgba, 4);
  const x = image.column * screen.cellWidth + image.offsetX;
  const y = image.row * screen.cellHeight + image.offsetY;
  return `<image x="${String(x)}" y="${String(y)}" width="${String(image.width)}" height="${String(image.height)}" preserveAspectRatio="none" style="image-rendering:pixelated" href="data:image/png;base64,${Buffer.from(png).toString("base64")}"/>`;
}

function screenSvg(screen: CapturedScreen): string {
  const { cellWidth, cellHeight } = screen;
  const width = String(screen.columns * cellWidth);
  const height = String(screen.rows * cellHeight);
  const backgrounds: string[] = [];
  const text: string[] = [];
  screen.cells.forEach((line, row) => {
    line.forEach((cell, column) => {
      const { foreground, background } = colorsOf(cell);
      const x = String(column * cellWidth);
      if (background !== "#000000") {
        backgrounds.push(
          `<rect x="${x}" y="${String(row * cellHeight)}" width="${String(cellWidth)}" height="${String(cellHeight)}" fill="${background}"/>`,
        );
      }
      if (cell.text.trim() === "") return;
      const style = [
        cell.bold ? ' font-weight="bold"' : "",
        cell.italic ? ' font-style="italic"' : "",
        cell.underline ? ' text-decoration="underline"' : "",
        cell.dim ? ' opacity="0.5"' : "",
      ].join("");
      text.push(
        `<text x="${x}" y="${String((row + 0.8) * cellHeight)}" fill="${foreground}"${style}>${escapeXml(cell.text)}</text>`,
      );
    });
  });
  const images = (below: boolean): string =>
    screen.images
      .filter((image) => image.z < 0 === below)
      .map((image) => svgImage(screen, image))
      .join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" font-family="monospace" font-size="${String(cellHeight * 0.8)}"><rect width="100%" height="100%" fill="#000000"/>${backgrounds.join("")}${images(true)}${text.join("")}${images(false)}</svg>`;
}
