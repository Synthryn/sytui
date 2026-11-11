import type { ReactElement } from "react";
import { Keyboard, type KeyboardEvent } from "sytui";
import type { TranscriptEntry } from "./transcript.ts";

// `role` and `aria-*` reach the direct host but are missing from the intrinsic element types.
export const role = (
  value: string,
  label?: string,
  extra: Record<string, unknown> = {},
): object => ({
  role: value,
  ...(label === undefined ? {} : { "aria-label": label }),
  ...extra,
});

/** A key event as a raw `view` handler gets it: unlike a component handler's, it keeps travelling unless stopped. */
export type ViewKeyEvent = Pick<KeyboardEvent, "key" | "modifiers" | "stopPropagation">;

/** `onKeyDown` reaches the direct host but is missing from the intrinsic element types. */
export const keyDown = (handler: (event: ViewKeyEvent) => void): object => ({ onKeyDown: handler });

/** `**bold**` spans and `#` headings; the subset the console's own summaries use. */
export function Markdown(props: {
  readonly source: string;
  readonly label: string;
  readonly className?: string;
}): ReactElement {
  return (
    <view className={`flex flex-col ${props.className ?? ""}`} {...role("document", props.label)}>
      {props.source.split("\n").map((line, index) => (
        <MarkdownLine key={index} line={line} />
      ))}
    </view>
  );
}

function MarkdownLine({ line }: { readonly line: string }): ReactElement {
  const heading = /^#{1,6}\s+(.*)$/u.exec(line);
  if (heading !== null) {
    return <text className="font-bold text-primary">{heading[1] ?? ""}</text>;
  }
  const spans = line.split("**");
  if (spans.length < 3) return <text>{line.length === 0 ? " " : line}</text>;
  return (
    <view className="flex flex-row">
      {spans.map((span, index) =>
        span.length === 0 ? null : (
          <text key={index} className={index % 2 === 1 ? "font-bold" : ""}>
            {span}
          </text>
        ),
      )}
    </view>
  );
}

/** A framed, monospaced block of at most `maxLines` lines. */
export function CodeBlock(props: {
  readonly code: string;
  readonly language: string;
  readonly label: string;
  readonly maxLines?: number;
  readonly className?: string;
}): ReactElement {
  const lines = props.code.split("\n").slice(0, props.maxLines);
  return (
    <view
      className={`flex flex-col bg-muted px-1 ${props.className ?? ""}`}
      {...role("document", props.label)}
    >
      {lines.map((line, index) => (
        <text key={index} className="whitespace-pre text-foreground">
          {line.length === 0 ? " " : line}
        </text>
      ))}
    </view>
  );
}

export interface StatusItem {
  readonly label: string;
  readonly value: string | number;
}

/** One quiet row of `label value` pairs. */
export function StatusBar(props: {
  readonly label: string;
  readonly items: readonly StatusItem[];
  readonly className?: string;
}): ReactElement {
  return (
    <view
      className={`flex flex-row gap-2 px-1 bg-muted ${props.className ?? ""}`}
      {...role("status", props.label)}
    >
      {props.items.map((item) => (
        <view key={item.label} className="flex flex-row gap-1">
          <text className="text-muted-foreground">{item.label}</text>
          <text className="text-foreground">{String(item.value)}</text>
        </view>
      ))}
    </view>
  );
}

const ENTRY_TONE: Readonly<Record<TranscriptEntry["role"], string>> = {
  system: "text-muted-foreground",
  assistant: "text-foreground",
  tool: "text-primary",
  error: "text-destructive",
};

function diffTone(content: string): string {
  const line = content.trimStart();
  if (line.startsWith("@@") || line.startsWith("diff ")) return "text-primary";
  if (line.startsWith("+")) return "text-foreground font-bold";
  if (line.startsWith("-")) return "text-destructive";
  return "text-foreground";
}

function StreamEntry({ entry }: { readonly entry: TranscriptEntry }): ReactElement {
  const tag = `${entry.role}: ${entry.kind}`;
  if (entry.kind === "markdown") return <Markdown source={entry.content} label={tag} />;
  if (entry.kind === "code") {
    const fence = /^\s*```[^\n]*\n?([\s\S]*?)(?:```\s*)?$/u.exec(entry.content);
    return (
      <CodeBlock
        code={fence === null ? entry.content : (fence[1] ?? "")}
        language={entry.language ?? "text"}
        label={tag}
      />
    );
  }
  const tone = entry.kind === "diff" ? diffTone(entry.content) : ENTRY_TONE[entry.role];
  return (
    <text className={`whitespace-pre ${tone}`} {...role("listitem", tag)}>
      {entry.content.length === 0 ? " " : entry.content}
    </text>
  );
}

function entryRows(entry: TranscriptEntry): number {
  return entry.kind === "markdown" || entry.kind === "code" ? entry.content.split("\n").length : 1;
}

/** The newest entries whose rows fit `rows`; the newest one is always kept. */
function newestWithin(entries: readonly TranscriptEntry[], rows: number): TranscriptEntry[] {
  const shown: TranscriptEntry[] = [];
  let budget = rows;
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index];
    if (entry === undefined) break;
    const height = entryRows(entry);
    if (shown.length > 0 && height > budget) break;
    shown.unshift(entry);
    budget -= height;
  }
  return shown;
}

/**
 * The newest streamed entries as one log. Only the entries that fit `rows` are mounted, however
 * many the transcript retains, so a 10,000-entry stream stays a bounded tree.
 */
export function AgentStream(props: {
  readonly entries: readonly TranscriptEntry[];
  readonly trimmed: number;
  readonly rows: number;
  readonly label: string;
  readonly emptyLabel: string;
  readonly className?: string;
}): ReactElement {
  let shown = newestWithin(props.entries, props.rows);
  // The notice takes a row of its own once anything is left out.
  if (shown.length < props.entries.length || props.trimmed > 0) {
    shown = newestWithin(props.entries, props.rows - 1);
  }
  const omitted = props.entries.length - shown.length + props.trimmed;
  return (
    <view
      className={`flex flex-col ${props.className ?? ""}`}
      {...role("log", props.label, { "aria-live": "polite" })}
    >
      {omitted > 0 ? (
        <text className="text-muted-foreground">{`${String(omitted)} older entries omitted`}</text>
      ) : null}
      {shown.length === 0 ? (
        <text className="text-muted-foreground">{props.emptyLabel}</text>
      ) : null}
      {shown.map((entry) => (
        <StreamEntry key={entry.id} entry={entry} />
      ))}
    </view>
  );
}

export interface LegendItem {
  readonly label: string;
  readonly keys: readonly string[];
  readonly description: string;
  /** What the compact legend shows instead of the keycaps and label. */
  readonly compact: string;
}

/** The shortcut list: keycaps and a description when `expanded`, one short line each otherwise. */
export function KeyboardLegend(props: {
  readonly label: string;
  readonly items: readonly LegendItem[];
  readonly expanded: boolean;
  readonly className?: string;
}): ReactElement {
  return (
    <view
      className={`flex flex-col ${props.className ?? ""}`}
      {...role("list", props.label, {
        "aria-valuetext": `${String(props.items.length)} shortcuts`,
      })}
    >
      {props.items.map((item) => (
        <view
          key={item.label}
          className="flex flex-row gap-1 overflow-clip h-[1rem]"
          {...role("listitem", item.label, { "aria-description": item.description })}
        >
          {props.expanded ? (
            <>
              {item.keys.map((key) => (
                <Keyboard key={key}>{key}</Keyboard>
              ))}
              <text className="text-muted-foreground">{item.label}</text>
            </>
          ) : (
            <text className="text-muted-foreground">{item.compact}</text>
          )}
        </view>
      ))}
    </view>
  );
}
