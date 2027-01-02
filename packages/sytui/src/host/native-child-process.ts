import {
  CHILD_PROCESS_MAX_DIMENSION,
  type ChildProcessHandle,
  type ChildProcessOptions,
  type ChildProcessProvider,
  type ChildProcessState,
  type ChildProcessStatus,
  type ChildScreen,
  type ChildScreenRun,
  type ChildScreenStyle,
} from "../jsx/index.ts";

import { invalidNativeArtifact } from "./native-loader-error.ts";
import { isRecord, ownedBytes } from "../runtime/guards.ts";

type NativeCall = (...args: readonly unknown[]) => unknown;

export type NativeChildPtyConstructor = new (
  options: Readonly<Record<string, unknown>>,
) => Readonly<Record<"poll" | "screen" | "write" | "resize" | "close", NativeCall>>;

const STATES: readonly ChildProcessState[] = ["running", "exited", "failed", "closed"];
const MOUSE_MODES = [0, 1000, 1002, 1003] as const;

function dimension(value: number, name: string): void {
  if (!Number.isSafeInteger(value) || value < 1 || value > CHILD_PROCESS_MAX_DIMENSION) {
    throw new RangeError(
      `child terminal ${name} must be 1..=${String(CHILD_PROCESS_MAX_DIMENSION)}`,
    );
  }
}

const isState = (value: unknown): value is ChildProcessState =>
  STATES.some((state) => state === value);
const isMouse = (value: unknown): value is ChildScreen["mouse"] =>
  MOUSE_MODES.some((mode) => mode === value);
const isCount = (value: unknown): value is number =>
  Number.isSafeInteger(value) && Number(value) >= 0;

// Every native result is re-validated, so a malformed or stale artifact fails closed.
export function nativeChildProcessProvider(
  Native: NativeChildPtyConstructor,
  artifactPath: string,
): ChildProcessProvider {
  const invalid = (message: string): Error => invalidNativeArtifact(message, artifactPath);
  return Object.freeze({
    spawn(options: ChildProcessOptions): ChildProcessHandle {
      dimension(options.columns, "columns");
      dimension(options.rows, "rows");
      if (typeof options.executable !== "string" || options.executable.length === 0) {
        throw new TypeError("child process executable must be a non-empty string");
      }
      const native = new Native({
        executable: options.executable,
        args: [...options.args],
        ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
        columns: options.columns,
        rows: options.rows,
      });
      let closed = false;
      return Object.freeze({
        poll(): ChildProcessStatus {
          const raw = native.poll(options.lightScheme?.() === true);
          if (!isRecord(raw) || !isState(raw.state) || !isCount(raw.bells)) {
            throw invalid("the artifact returned an invalid child process status");
          }
          return {
            state: raw.state,
            changed: raw.changed === true,
            exitCode: typeof raw.exitCode === "number" ? raw.exitCode : null,
            signal: typeof raw.signal === "number" ? raw.signal : null,
            error: typeof raw.error === "string" ? raw.error : null,
            title: typeof raw.title === "string" ? raw.title : null,
            clipboard: typeof raw.clipboard === "string" ? raw.clipboard : null,
            clipboardRefused: raw.clipboardRefused === true,
            bells: raw.bells,
          };
        },
        screen(scrolledRows = 0): ChildScreen {
          return checkedScreen(native.screen(scrolledRows), invalid);
        },
        write(bytes: Uint8Array): void {
          native.write(ownedBytes(bytes));
        },
        resize(columns: number, rows: number): void {
          dimension(columns, "columns");
          dimension(rows, "rows");
          native.resize(columns, rows);
        },
        close(): void {
          if (closed) return;
          closed = true;
          native.close();
        },
      });
    },
  });
}

function checkedStyle(raw: unknown): ChildScreenStyle | undefined {
  if (
    !isRecord(raw) ||
    typeof raw.foreground !== "string" ||
    typeof raw.background !== "string" ||
    typeof raw.bold !== "boolean" ||
    typeof raw.dim !== "boolean" ||
    typeof raw.italic !== "boolean" ||
    typeof raw.underline !== "boolean" ||
    typeof raw.strikethrough !== "boolean" ||
    typeof raw.inverse !== "boolean"
  ) {
    return undefined;
  }
  const { foreground, background, bold, dim, italic, underline, strikethrough, inverse } = raw;
  return { foreground, background, bold, dim, italic, underline, strikethrough, inverse };
}

function checkedRun(raw: unknown, styles: number): ChildScreenRun | undefined {
  if (
    !isRecord(raw) ||
    typeof raw.text !== "string" ||
    !isCount(raw.style) ||
    raw.style >= styles
  ) {
    return undefined;
  }
  return { text: raw.text, style: raw.style };
}

function checkedScreen(raw: unknown, invalid: (message: string) => Error): ChildScreen {
  if (
    !isRecord(raw) ||
    !isCount(raw.columns) ||
    !isCount(raw.rows) ||
    !isCount(raw.historyRows) ||
    !isCount(raw.scrolledOff) ||
    !isCount(raw.scrolledRows) ||
    !Array.isArray(raw.styles) ||
    !Array.isArray(raw.lines) ||
    raw.lines.length !== raw.rows ||
    !isMouse(raw.mouse)
  ) {
    throw invalid("the artifact returned an invalid child screen");
  }
  const styles = (raw.styles as readonly unknown[]).map(checkedStyle);
  const lines = (raw.lines as readonly unknown[]).map((line) =>
    Array.isArray(line)
      ? (line as readonly unknown[]).map((run) => checkedRun(run, styles.length))
      : undefined,
  );
  const goodStyles = styles.filter((style) => style !== undefined);
  const goodLines = lines.map((line) => line?.filter((run) => run !== undefined));
  if (
    goodStyles.length !== styles.length ||
    goodLines.some((line, row) => line === undefined || line.length !== lines[row]?.length)
  ) {
    throw invalid("the artifact returned an invalid child screen");
  }
  const cursor =
    isCount(raw.cursorRow) && isCount(raw.cursorColumn)
      ? { row: raw.cursorRow, column: raw.cursorColumn }
      : null;
  return {
    columns: raw.columns,
    rows: raw.rows,
    cursor,
    alternate: raw.alternate === true,
    applicationCursor: raw.applicationCursor === true,
    bracketedPaste: raw.bracketedPaste === true,
    mouse: raw.mouse,
    mouseSgr: raw.mouseSgr === true,
    historyRows: raw.historyRows,
    scrolledOff: raw.scrolledOff,
    scrolledRows: raw.scrolledRows,
    styles: goodStyles,
    lines: goodLines.flatMap((line) => (line === undefined ? [] : [line])),
  };
}
