import type { ComponentDoc } from "./docs/shared/doc.ts";
import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactElement,
  type ReactNode,
} from "react";
import { Button, Heading, Keyboard, useRenderContext, type SytuiClipboard } from "@synthryn/sytui";
import { wrapCode, type CodeToken } from "./highlight.ts";
import { ICON } from "./icons.ts";
import { IconLabel } from "./icon-label.tsx";
import { PanelWidth } from "./scroll.tsx";

export type Clipboard = Pick<SytuiClipboard, "write">;

// `role` is accepted by the direct host but missing from the intrinsic element types.
export const ROLE = {
  region: { role: "region" },
  status: { role: "status" },
  document: { role: "document" },
};

/** Body text: the primary tone, so long prose stays readable. */
const PROSE = "text-foreground";

/** Columns of the page content. */
const WidthContext = createContext(80);
/** Whether the page being drawn centres its demos: compact demos do, field and list demos keep their stretched width. */
const CentredContext = createContext(false);
const CENTRED_GROUPS: readonly string[] = ["Actions", "Status", "Media", "Typography", "Layout"];

/** From this content width a table is a row of columns; below, each entry stacks. */
const TABLE_FROM = 72;
/** Code longer than this many lines starts collapsed to `COLLAPSED_LINES`. */
const COLLAPSE_ABOVE = 25;
const COLLAPSED_LINES = 12;
const COPIED_FOR_MS = 2000;

const clamp = (value: number, low: number, high: number): number =>
  Math.max(low, Math.min(high, value));
const longest = (values: readonly string[]): number =>
  values.reduce((most, value) => Math.max(most, value.length), 0);
const column = (cells: number): { width: string } => ({ width: `${String(cells)}ch` });

/** A heading with room above; the page's sections carry a rule, sub-examples only a lighter heading. */
export function Section({
  title,
  label = title,
  level = 2,
  children,
}: {
  title: string;
  /** The region's accessible name, when it must differ from the heading (a part's "Props"). */
  label?: string;
  level?: 2 | 3;
  children: ReactNode;
}): ReactElement {
  return (
    <div
      className={`flex flex-col ${level === 2 ? "mt-2" : "mt-1"}`}
      aria-label={label}
      {...ROLE.region}
    >
      <Heading level={level} className="text-foreground font-bold">
        {title}
      </Heading>
      {level === 2 ? <Rule strong /> : null}
      <div className="flex flex-col pt-1">{children}</div>
    </div>
  );
}

function Rule({ strong = false }: { strong?: boolean }): ReactElement {
  return (
    <div
      className={`w-full border-t ${strong ? "border-border" : "border-secondary"}`}
      aria-hidden
    />
  );
}

const isCode = (part: string): boolean =>
  part.length > 1 && part.startsWith("`") && part.endsWith("`");

/**
 * Text whose `backtick` spans read as inline code; words wrap only when a span is present. A word
 * keeps its trailing space in its own run, so consecutive plain words are one line of shaped text
 * instead of boxes with a cell between them.
 */
function Rich({ text, className = PROSE }: { text: string; className?: string }): ReactElement {
  if (!text.includes("`")) return <span className={`whitespace-normal ${className}`}>{text}</span>;
  const words = text.match(/(?:[^\s`]|`[^`]*`)+/gu) ?? [];
  return (
    <div className="flex flex-row flex-wrap">
      {words.map((word, index) => {
        const parts = word.split(/(`[^`]*`)/u).filter((part) => part !== "");
        const last = parts.at(-1) ?? "";
        if (index < words.length - 1) {
          if (isCode(last)) parts.push(" ");
          else parts[parts.length - 1] = `${last} `;
        }
        return (
          <div key={index} className="flex flex-row">
            {parts.map((part, at) =>
              isCode(part) ? (
                <span
                  key={at}
                  className="font-mono whitespace-pre bg-secondary text-secondary-foreground rounded-md px-1"
                >
                  {part.slice(1, -1)}
                </span>
              ) : (
                <span key={at} className={`whitespace-pre ${className}`}>
                  {part}
                </span>
              ),
            )}
          </div>
        );
      })}
    </div>
  );
}

/** A raised frame around an example or a block of code. */
const FRAME = "flex flex-col bg-background rounded-xl px-3 py-1";

export const CODE_COLOR: Readonly<Record<CodeToken["kind"], string>> = {
  plain: "text-foreground",
  keyword: "text-pink-800 dark:text-pink-300",
  string: "text-emerald-800 dark:text-emerald-300",
  tag: "text-orange-800 dark:text-orange-300",
  number: "text-sky-800 dark:text-sky-300",
  comment: "text-muted-foreground",
};

/** Source rows, wrapped to the width this view is given (leading spaces are kept as indentation). */
function Code({ source }: { source: string }): ReactElement {
  const page = useContext(WidthContext);
  // The page less the example frame (6 cells).
  const width = page - 6;
  const rows = useMemo(
    () => source.split("\n").flatMap((line) => (line === "" ? [[]] : wrapCode(line, width))),
    [source, width],
  );
  return (
    <div className="flex flex-col min-w-0 overflow-hidden">
      {rows.map((tokens, row) => (
        <div key={row} className="flex flex-row">
          {tokens.length === 0 ? (
            <span className="font-mono"> </span>
          ) : (
            tokens.map((token, at) => (
              <span key={at} className={`font-mono whitespace-pre ${CODE_COLOR[token.kind]}`}>
                {token.text}
              </span>
            ))
          )}
        </div>
      ))}
    </div>
  );
}

/** Code with a header row holding the language and the copy button; long sources start collapsed. */
function CodeBlock({
  source,
  title,
  clipboard,
}: {
  source: string;
  title?: string;
  clipboard?: Clipboard;
}): ReactElement {
  const [status, setStatus] = useState("");
  const [expanded, setExpanded] = useState(false);
  const copied = status.startsWith("Copied");
  useEffect(() => {
    if (!status.startsWith("Copied")) return undefined;
    const timer = setTimeout(() => setStatus(""), COPIED_FOR_MS);
    return () => clearTimeout(timer);
  }, [status]);
  const copy = (): void => {
    if (clipboard === undefined) {
      setStatus("Copy needs a terminal with clipboard access");
      return;
    }
    void clipboard.write(source).then((receipt) => {
      setStatus(
        receipt.ok
          ? `Copied ${String(source.length)} characters (OSC 52, ${receipt.acceptance})`
          : `Copy failed: ${receipt.message}`,
      );
      return undefined;
    });
  };
  const lines = source.split("\n");
  const collapsible = lines.length > COLLAPSE_ABOVE;
  const shown = collapsible && !expanded ? lines.slice(0, COLLAPSED_LINES).join("\n") : source;
  return (
    <div className="flex flex-col bg-card rounded-lg px-2 py-1">
      <div className="flex flex-row items-center gap-2">
        <span
          {...ROLE.status}
          className={`flex-1 min-w-0 whitespace-normal ${status === "" ? "text-muted-foreground" : "text-foreground"}`}
        >
          {status === "" ? "tsx" : status}
        </span>
        <Button
          size="sm"
          variant="secondary"
          onPress={copy}
          aria-label={title === undefined ? "Copy source" : `Copy ${title} source`}
        >
          {copied ? (
            <IconLabel icon={ICON.check} label="Copied" />
          ) : (
            <IconLabel icon={ICON.copy} label="Copy" />
          )}
        </Button>
      </div>
      <Code source={shown} />
      {collapsible ? (
        <div className="flex flex-row -ml-2">
          <Button size="sm" variant="quiet" onPress={() => setExpanded(!expanded)}>
            {expanded ? "Show less" : `Show all ${String(lines.length)} lines`}
          </Button>
        </div>
      ) : null}
    </div>
  );
}

/** Centres an example in its card (or, with `fill`, spans the card); a centred example is at least 40 columns wide when the page has room. */
function Stage({ children, fill }: { children: ReactNode; fill: boolean }): ReactElement {
  const roomy = useContext(WidthContext) >= 52;
  const centred = useContext(CentredContext);
  const direction = centred && roomy && !fill ? "flex-row justify-center" : "flex-col";
  const width = fill || !roomy ? "w-full" : "min-w-[40ch]";
  return (
    <div className="flex flex-col items-center py-1">
      <div className={`flex ${direction} max-w-full ${width}`}>{children}</div>
    </div>
  );
}

function Example({
  Demo,
  source,
  title,
  label = title === undefined ? "Example" : `${title} example`,
  fill = false,
  clipboard,
}: {
  Demo: () => ReactElement;
  source: string | undefined;
  title?: string;
  label?: string;
  fill?: boolean;
  clipboard?: Clipboard;
}): ReactElement {
  return (
    <div className={FRAME} aria-label={label} {...ROLE.region}>
      <Stage fill={fill}>
        <Demo />
      </Stage>
      {source === undefined ? null : (
        <CodeBlock
          source={source}
          {...(title === undefined ? {} : { title })}
          {...(clipboard ? { clipboard } : {})}
        />
      )}
    </div>
  );
}

function Variants({
  doc,
  nested,
  clipboard,
}: {
  doc: ComponentDoc;
  nested: boolean;
  clipboard?: Clipboard;
}): ReactElement | null {
  const variants = doc.variants ?? [];
  if (variants.length === 0) return null;
  return (
    <Section
      title="Examples"
      label={nested ? `${doc.name} examples` : "Examples"}
      level={nested ? 3 : 2}
    >
      {variants.map(({ title, Demo, source }) => (
        <Section
          key={`${doc.slug}:${title}`}
          title={title}
          label={`${doc.name} ${title}`}
          level={3}
        >
          <Example
            Demo={Demo}
            source={source}
            title={title}
            label={`${doc.name} ${title} example`}
            fill={doc.stage === "fill"}
            {...(clipboard ? { clipboard } : {})}
          />
        </Section>
      ))}
    </Section>
  );
}

interface Row {
  name: string;
  type?: string | undefined;
  default?: string | undefined;
  description: string;
}

/**
 * Name, type, default and description as a table with a header row; a column only exists when some
 * row has a value for it. Below `TABLE_FROM` columns each entry stacks: name and type, default, text.
 */
const header = (label: string, cells: number): ReactElement => (
  <div className="shrink-0" style={column(cells)}>
    <span className="font-bold text-foreground">{label}</span>
  </div>
);

/** The longest default that stays in its column; a longer one moves under the description, where it has the room. */
const DEFAULT_COLUMN_MAX = 20;
const fitsColumn = (row: Row): boolean =>
  row.default !== undefined && row.default.length + 3 <= DEFAULT_COLUMN_MAX;

function DocTable({ rows }: { rows: readonly Row[] }): ReactElement {
  const width = useContext(WidthContext);
  const hasType = rows.some((row) => row.type !== undefined);
  const hasDefault = rows.some(fitsColumn);
  if (width < TABLE_FROM) {
    return (
      <div className="flex flex-col">
        {rows.map((row) => (
          <div key={row.name} className="flex flex-col">
            <Rule />
            <div className="flex flex-row flex-wrap gap-x-2">
              <span className="font-bold text-foreground">{row.name}</span>
              {row.type === undefined ? null : (
                <span className="text-ring whitespace-normal min-w-0">{row.type}</span>
              )}
            </div>
            {row.default === undefined ? null : (
              <div className="flex flex-row gap-1">
                <span className="text-muted-foreground">default</span>
                <span className="text-foreground whitespace-normal flex-1 min-w-0">
                  {row.default}
                </span>
              </div>
            )}
            <Rich text={row.description} />
          </div>
        ))}
      </div>
    );
  }
  const nameCells = clamp(longest(rows.map((row) => row.name)) + 3, 10, 26);
  const defaultCells = hasDefault
    ? clamp(
        longest(rows.filter(fitsColumn).map((row) => row.default ?? "")) + 3,
        10,
        DEFAULT_COLUMN_MAX,
      )
    : 0;
  const typeCells = hasType
    ? clamp(
        longest(rows.map((row) => row.type ?? "")) + 3,
        12,
        Math.min(30, Math.max(12, width - nameCells - defaultCells - 28)),
      )
    : 0;
  return (
    <div className="flex flex-col">
      <div className="flex flex-row py-[8px] bg-muted rounded-md px-2">
        {header("Name", nameCells)}
        {hasType ? header("Type", typeCells) : null}
        {hasDefault ? header("Default", defaultCells) : null}
        <span className="font-bold text-foreground flex-1">Description</span>
      </div>
      <div className="pt-1" />
      {rows.map((row) => (
        <div key={row.name} className="flex flex-col">
          <div className="flex flex-row py-[8px] px-2">
            <div className="shrink-0 pr-2" style={column(nameCells)}>
              <span className="font-bold text-foreground whitespace-normal">{row.name}</span>
            </div>
            {hasType ? (
              <div className="shrink-0 pr-2" style={column(typeCells)}>
                <span className="text-ring whitespace-normal">{row.type ?? ""}</span>
              </div>
            ) : null}
            {hasDefault ? (
              <div className="shrink-0 pr-2" style={column(defaultCells)}>
                <span className="text-foreground whitespace-normal">
                  {fitsColumn(row) ? row.default : ""}
                </span>
              </div>
            ) : null}
            <div className="flex flex-col flex-1 min-w-0">
              <Rich text={row.description} />
              {row.default === undefined || fitsColumn(row) ? null : (
                <div className="flex flex-row gap-1">
                  <span className="text-muted-foreground">default</span>
                  <span className="text-foreground whitespace-normal flex-1 min-w-0">
                    {row.default}
                  </span>
                </div>
              )}
            </div>
          </div>
          <Rule />
        </div>
      ))}
    </div>
  );
}

function Keys({ keys }: { keys: ComponentDoc["keys"] }): ReactElement {
  const width = useContext(WidthContext);
  const cells = clamp(longest(keys.map((entry) => entry.key)) + 4, 10, Math.floor(width * 0.4));
  return (
    <div className="flex flex-col">
      <div className="flex flex-row">
        <div className="shrink-0" style={column(cells)}>
          <span className="font-bold text-foreground">Key</span>
        </div>
        <span className="font-bold text-foreground flex-1">Action</span>
      </div>
      <Rule strong />
      {keys.map((entry) => (
        <div key={entry.key} className="flex flex-col">
          <div className="flex flex-row">
            <div className="flex flex-row shrink-0 pr-2" style={column(cells)}>
              <Keyboard className="bg-secondary text-secondary-foreground font-bold px-1 w-fit rounded-md">
                {entry.key}
              </Keyboard>
            </div>
            <div className="flex flex-col flex-1 min-w-0">
              <Rich text={entry.action} />
            </div>
          </div>
          <Rule />
        </div>
      ))}
    </div>
  );
}

function Accessibility({ a11y }: { a11y: ComponentDoc["a11y"] }): ReactElement {
  const facts: readonly (readonly [string, string])[] = [
    ["Role", a11y.role],
    ["Name", a11y.name],
    ["States", a11y.states.join(", ")],
  ];
  return (
    <div className="flex flex-col">
      {facts.map(([label, value]) =>
        value === "" ? null : (
          <div key={label} className="flex flex-row">
            <div className="shrink-0" style={column(10)}>
              <span className="font-bold text-foreground">{label}</span>
            </div>
            <div className="flex flex-col flex-1 min-w-0">
              <Rich text={value} />
            </div>
          </div>
        ),
      )}
      {a11y.notes.length === 0 ? null : <div className="h-1" />}
      {a11y.notes.map((note) => (
        <div key={note} className="flex flex-row gap-1">
          <span className="text-muted-foreground shrink-0">•</span>
          <div className="flex flex-col flex-1 min-w-0">
            <Rich text={note} />
          </div>
        </div>
      ))}
    </div>
  );
}

/**
 * The reference sections of one doc. A part's sit one heading level down and carry its name in
 * their region labels, so a page that documents several parts has no two regions of one name.
 */
function Reference({ doc, nested }: { doc: ComponentDoc; nested: boolean }): ReactElement {
  const level = nested ? 3 : 2;
  const label = (title: string): string => (nested ? `${doc.name} ${title.toLowerCase()}` : title);
  return (
    <>
      {doc.props.length === 0 ? null : (
        <Section title="Props" label={label("Props")} level={level}>
          <DocTable rows={doc.props} />
        </Section>
      )}
      {doc.renderProps.length === 0 ? null : (
        <Section title="Render props" label={label("Render props")} level={level}>
          <DocTable rows={doc.renderProps} />
        </Section>
      )}
      {doc.dataAttributes.length === 0 ? null : (
        <Section title="Data attributes" label={label("Data attributes")} level={level}>
          <DocTable rows={doc.dataAttributes} />
        </Section>
      )}
      {doc.keys.length === 0 ? null : (
        <Section title="Keyboard" label={label("Keyboard")} level={level}>
          <Keys keys={doc.keys} />
        </Section>
      )}
      <Section title="Accessibility" label={label("Accessibility")} level={level}>
        <Accessibility a11y={doc.a11y} />
      </Section>
    </>
  );
}

/** The first sentence of a description. */
const lead = (text: string): string => text.split(/(?<=[.!?])\s/u)[0] ?? text;

/** A sub-component documented on its parent's page: its own description, example and reference. */
function Part({ doc, clipboard }: { doc: ComponentDoc; clipboard?: Clipboard }): ReactElement {
  return (
    <Section title={doc.name}>
      <Rich text={doc.description} />
      <Example
        key={doc.slug}
        Demo={doc.Demo}
        source={doc.source}
        label={`${doc.name} example`}
        fill={doc.stage === "fill"}
        {...(clipboard ? { clipboard } : {})}
      />
      <Variants doc={doc} nested {...(clipboard ? { clipboard } : {})} />
      <Reference doc={doc} nested />
    </Section>
  );
}

/** The documentation page of one component and the parts it owns. */
export function DocPage({
  doc,
  clipboard,
  cells = false,
}: {
  doc: ComponentDoc;
  clipboard?: Clipboard;
  /** The cell route draws no scaled glyphs, so the title takes one row instead of three. */
  cells?: boolean;
}): ReactElement {
  // Before the panel's first layout the window width stands in; the measured width replaces it once.
  const measured = useContext(PanelWidth);
  const columns = useRenderContext().viewport.columns;
  const width = Math.min(112, measured ?? columns);
  const parts = doc.parts ?? [];
  return (
    <WidthContext.Provider value={width}>
      <CentredContext.Provider value={doc.stage === "center" || CENTRED_GROUPS.includes(doc.group)}>
        <div
          className="flex flex-col gap-1 w-full max-w-[112ch]"
          {...ROLE.document}
          aria-label={doc.name}
        >
          <div className="flex flex-col">
            <Heading level={1} className={`text-foreground font-bold ${cells ? "" : "text-3xl"}`}>
              {doc.name}
            </Heading>
            <div className="flex flex-col max-w-[96ch] pr-2">
              <Rich text={doc.description} />
            </div>
          </div>
          <Example
            key={doc.slug}
            Demo={doc.Demo}
            source={doc.source}
            fill={doc.stage === "fill"}
            {...(clipboard ? { clipboard } : {})}
          />
          {parts.length === 0 ? null : (
            <Section title="Anatomy">
              <DocTable
                rows={[doc, ...parts].map((entry) => ({
                  name: entry.name,
                  description: lead(entry.description),
                }))}
              />
            </Section>
          )}
          <Variants doc={doc} nested={false} {...(clipboard ? { clipboard } : {})} />
          <Reference doc={doc} nested={false} />
          {parts.map((part) => (
            <Part key={part.slug} doc={part} {...(clipboard ? { clipboard } : {})} />
          ))}
        </div>
      </CentredContext.Provider>
    </WidthContext.Provider>
  );
}
