import { isSemanticRole, semanticRoleSemantics } from "../spec/semantic-roles.ts";
import type {
  AppRecord,
  ConsoleLevel,
  ConsoleRecord,
  ElementClass,
  ElementRecord,
  ElementStyle,
  FrameRecord,
  InputRecord,
  ResizeRecord,
  ScreenRecord,
} from "./schema.ts";

/** Wraps text in a style; gives it back as it is where colours are off. */
export type Paint = (style: "dim" | "red" | "yellow", text: string) => string;

const STYLES = { dim: 2, red: 31, yellow: 33 } as const;

export function painter(colors: boolean): Paint {
  return colors
    ? (style, text) => (text === "" ? "" : `\u001b[${STYLES[style]}m${text}\u001b[0m`)
    : (_style, text) => text;
}

const LEVEL_STYLES: Partial<Readonly<Record<ConsoleLevel, "red" | "yellow">>> = {
  error: "red",
  warn: "yellow",
};

/** On one line, so that no text of an app can look like a line of its own. */
export function inline(text: string, most = 200): string {
  const line = text.replace(/\s+/gu, " ").trim();
  return line.length > most ? `${line.slice(0, most - 1)}…` : line;
}

function table(rows: readonly (readonly string[])[]): string {
  const widths: number[] = [];
  for (const row of rows) {
    row.forEach((cell, index) => {
      widths[index] = Math.max(widths[index] ?? 0, cell.length);
    });
  }
  return rows
    .map(
      (row) =>
        `${row
          .map((cell, at) => cell.padEnd(widths[at] ?? 0))
          .join("  ")
          .trimEnd()}\n`,
    )
    .join("");
}

const two = (part: number): string => String(part).padStart(2, "0");

/** The time of day here, to the millisecond. */
function clockTime(iso: string): string {
  const at = new Date(iso);
  const ms = String(at.getMilliseconds()).padStart(3, "0");
  return `${two(at.getHours())}:${two(at.getMinutes())}:${two(at.getSeconds())}.${ms}`;
}

export function printApps(apps: readonly AppRecord[]): string {
  return table([
    ["PID", "NAME", "STARTED", "FOLDER", "COMMAND"],
    ...apps.map((app) => [
      String(app.pid),
      inline(app.app, 40),
      clockTime(app.started),
      inline(app.folder),
      inline(app.command),
    ]),
  ]);
}

/** Further lines of a message are indented: only a record starts at the left edge. */
export function printConsole(record: ConsoleRecord, paint: Paint): string {
  const head = `${clockTime(record.time)}  ${record.level.padEnd(5)}  ${record.source.padEnd(6)}  `;
  const indent = " ".repeat(head.length);
  const style = LEVEL_STYLES[record.level];
  const message = `${record.message}${record.cut ? " … (cut)" : ""}`.replace(
    /[\n\u2028\u2029]/gu,
    `\n${indent}`,
  );
  const wrong = record.level === "error" || record.level === "warn" || record.level === "trace";
  const place = wrong ? (record.stack?.split("\n")[0] ?? "") : "";
  return (
    paint("dim", head) +
    (style === undefined ? message : paint(style, message)) +
    (place === "" ? "" : `\n${indent}${paint("dim", inline(place))}`) +
    "\n"
  );
}

export function printElements(elements: readonly ElementRecord[]): string {
  const rows = [
    ["ID", "ELEMENT", "NAME", "TESTID", "BOX", "STATE"],
    ...elements.map((element) => [
      inline(element.id, 40),
      inline(element.role ?? element.tag, 20),
      inline(element.name ?? element.text ?? "", 40),
      inline(element.testId ?? "", 30),
      `${element.box.column},${element.box.row} ${element.box.width}x${element.box.height}`,
      stateOf(element),
    ]),
  ];
  const lines = table(rows).split("\n");
  return elements.reduce(
    (text, { styles, classes }, index) =>
      [
        `${text}${lines[index + 1] ?? ""}\n`,
        ...(styles ?? []).map(printStyle),
        ...(classes ?? []).filter(({ state }) => state !== "applies").map(printClass),
      ].join(""),
    `${lines[0] ?? ""}\n`,
  );
}

/** What a press goes to; `receiver` is that element where it is known. */
export function printPress(
  { pointer }: Pick<ElementRecord, "pointer">,
  receiver: ElementRecord | undefined,
): string {
  if (pointer === null) return "";
  if (pointer.id === null) return "a press here goes to nobody\n";
  const id = inline(pointer.id, 40);
  if (receiver === undefined) return `a press here goes to id ${id}\n`;
  const name = receiver.name ?? receiver.text ?? receiver.testId;
  const words = [
    inline(receiver.role ?? receiver.tag, 20),
    ...(name === null ? [] : [JSON.stringify(inline(name, 40))]),
  ];
  return `a press here goes to ${words.join(" ")} (id ${id})\n`;
}

/** What the engine uses, then what is written where that differs; only the latter where it does not tell. */
function printStyle({ property, value, computed, from }: ElementStyle): string {
  const used = computed?.text ?? value;
  const written = used === value ? "" : `  (${inline(value, 80)})`;
  const origin = from === null ? "" : `  from ${inline(from, 80)}`;
  return `    ${inline(property, 40)}: ${inline(used, 80)}${written}${origin}\n`;
}

const OUTCOMES: Readonly<Record<ElementClass["state"], string>> = {
  applies: "applies",
  lost: "lost to more than one class",
  off: "off",
  rejected: "rejected",
  unknown: "not known whether it applies",
};
const REASONS: Readonly<Record<NonNullable<ElementClass["reason"]>, string>> = {
  unknown: "not a Tailwind class",
  unsupported: "SyTUI does not draw this",
};

function printClass({ name, state, to, reason }: ElementClass): string {
  const outcome =
    reason !== null ? REASONS[reason] : to !== null ? `lost to ${inline(to, 80)}` : OUTCOMES[state];
  return `    ${inline(name, 80)}  ${outcome}\n`;
}

/**
 * Whether this role always has a selection. Elsewhere `selected` is false also where nothing can
 * be selected, as in most menus and lists.
 */
function hasSelection(role: string | null): boolean {
  return isSemanticRole(role) && semanticRoleSemantics(role).state.selected === "required";
}

function stateOf(element: ElementRecord): string {
  const { state, value } = element;
  const words = [
    element.visibility === "visible" ? "" : element.visibility,
    element.clippedBy === null ? "" : `by ${inline(element.clippedBy, 40)}`,
    element.focused ? "focused" : "",
    element.redacted ? "value withheld" : "",
    value === null ? "" : `value ${JSON.stringify(inline(value, 40))}`,
  ];
  if (state !== null) {
    words.push(
      state.disabled ? "disabled" : "",
      state.checked === null ? "" : `checked ${state.checked}`,
      state.expanded === null ? "" : `expanded ${state.expanded}`,
      state.selected === true || (state.selected === false && hasSelection(element.role))
        ? `selected ${state.selected}`
        : "",
    );
  }
  return inline(words.filter((word) => word !== "").join(", "));
}

export function printScreen(screen: ScreenRecord): string {
  return screen.text
    .map((row) => `${row.replace(/[\n\t\u2028\u2029]/gu, " ").trimEnd()}\n`)
    .join("");
}

const ms = (value: number | null): string => (value === null ? "-" : value.toFixed(1));

const targetWords = ({ id, name }: NonNullable<FrameRecord["target"]>): string =>
  name === null || name === "" ? `id ${id}` : `${inline(name)} (id ${id})`;

export function printFrames(
  records: readonly (FrameRecord | ResizeRecord | InputRecord)[],
): string {
  const frames = records.filter((record) => record.type === "frame");
  const sizes = records.filter((record) => record.type === "resize");
  const inputs = records.filter((record) => record.type === "input");
  return [
    frames.length === 0
      ? ""
      : table([
          [
            "FRAME",
            "TIME",
            "CAUSE",
            "TOTAL MS",
            "JS MS",
            "ENGINE MS",
            "CHANGES",
            "BYTES",
            "SIZE",
            "TARGET",
          ],
          ...frames.map((frame) => [
            String(frame.frame),
            clockTime(frame.time),
            frame.cause,
            ms(frame.totalMs),
            ms(frame.jsMs),
            ms(frame.nativeMs),
            String(frame.ops),
            String(frame.outputBytes ?? "-"),
            `${frame.columns}x${frame.rows}`,
            frame.target === null ? "-" : targetWords(frame.target),
          ]),
        ]),
    ...sizes.map(
      (size) =>
        `resize  ${clockTime(size.heard)}  ${size.columns}x${size.rows}  ${
          size.drawnFrame === null ? "not drawn yet" : `drawn in frame ${size.drawnFrame}`
        }\n`,
    ),
    ...inputs.map(printInput),
  ].join("");
}

function printInput({ waitingBytes, waitingEvents, oldestMs, held }: InputRecord): string {
  if (waitingBytes === null && waitingEvents === null) return "Input waiting: not known\n";
  if (waitingBytes === 0 && waitingEvents === 0) return "Input waiting: none\n";
  const bytes =
    waitingBytes === null
      ? "unread bytes not known"
      : held
        ? `at least ${waitingBytes} bytes not read (SyTUI stopped reading until the app catches up; the terminal may hold more)`
        : `${waitingBytes} bytes not read`;
  const events =
    waitingEvents === null ? "unhandled events not known" : `${waitingEvents} events not handled`;
  const age = oldestMs === null ? "age not known" : `oldest ${(oldestMs / 1000).toFixed(1)} s`;
  return `Input waiting: ${bytes}, ${events}, ${age}\n`;
}
