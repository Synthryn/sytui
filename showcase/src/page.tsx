import type { ComponentDoc } from "./docs/shared/doc.ts";
import { useState, type ReactElement, type ReactNode } from "react";
import {
  Heading,
  SelectionIndicator,
  Tab,
  TabList,
  Tabs,
  useRenderContext,
  useScrollPanelWidth,
} from "@synthryn/sytui";
import {
  CAPTION,
  Hairline,
  KeyCap,
  LookContext,
  Panel,
  PanelHead,
  PROSE,
  ROLE,
  useLook,
  type Clipboard,
} from "./chrome.tsx";
import { CodePanel } from "./code.tsx";
import { Playground } from "./playground.tsx";
import { countOf, StateGrid } from "./state-grid.tsx";
import { pageWidth } from "./app-page.ts";

export { ROLE, type Clipboard } from "./chrome.tsx";
export { CODE_COLOR } from "./code.tsx";

/** The widest page; a wider terminal keeps it in the middle. */
export const PAGE_MAX = 132;

const clamp = (value: number, low: number, high: number): number =>
  Math.max(low, Math.min(high, value));
const longest = (values: readonly string[]): number =>
  values.reduce((most, value) => Math.max(most, value.length), 0);
const column = (cells: number): { width: string } => ({ width: `${String(cells)}ch` });

/** A named part of a page: one row of title, one free row above and below it. */
export function Section(props: {
  title: string;
  /** The region's accessible name, when it must differ from the heading (a part's "Props"). */
  label?: string;
  /** Said beside the title. */
  note?: string;
  children: ReactNode;
}): ReactElement {
  const { pixels } = useLook();
  return (
    <div className="flex flex-col gap-4" aria-label={props.label ?? props.title} {...ROLE.region}>
      <div className="flex flex-row items-center gap-[2ch]">
        <Heading level={2} className="text-base font-semibold">
          {props.title}
        </Heading>
        {props.note === undefined ? null : (
          <span className={pixels ? "text-sm text-muted-foreground" : "text-muted-foreground"}>
            {props.note}
          </span>
        )}
      </div>
      <div className="flex flex-col">{props.children}</div>
    </div>
  );
}

const isCode = (part: string): boolean =>
  part.length > 1 && part.startsWith("`") && part.endsWith("`");

/**
 * Words wrap only when a `backtick` span is present. Each keeps its trailing space in its own run,
 * so consecutive plain words stay one line of shaped text without a cell between boxes.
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
                <span key={at} className="font-mono whitespace-pre text-foreground">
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

interface Row {
  name: string;
  type?: string | undefined;
  default?: string | undefined;
  description: string;
}

const TABLE_FROM = 72;

/**
 * Rows a wrapped description takes, near enough to give its row even space above and below. Small
 * proportional type puts about four letters in three cells.
 */
const linesOf = (text: string, width: number, pixels: boolean): number =>
  Math.max(1, Math.ceil((text.length * (pixels ? 0.74 : 1.04)) / Math.max(1, width)));

/** Names, types and descriptions in columns that every row shares; narrow pages stack each entry. */
function DocTable({ rows }: { rows: readonly Row[] }): ReactElement {
  const { width, pixels } = useLook();
  const small = pixels ? "text-sm" : "";
  if (width < TABLE_FROM) {
    return (
      <Panel>
        {rows.map((row, at) => (
          <div key={row.name} className="relative flex flex-col px-4 py-4">
            {at === 0 ? null : <Hairline edge="top" />}
            <div className="flex flex-row flex-wrap gap-x-[2ch]">
              <span className="font-medium text-foreground">{row.name}</span>
              {row.type === undefined ? null : (
                <span className="font-mono text-muted-foreground whitespace-normal min-w-0">
                  {row.type}
                </span>
              )}
            </div>
            <Rich text={row.description} />
          </div>
        ))}
      </Panel>
    );
  }
  const caption = pixels ? CAPTION : "text-muted-foreground";
  const hasType = rows.some((row) => row.type !== undefined);
  const names = clamp(longest(rows.map((row) => row.name)) + 2, 10, 26);
  const types = hasType
    ? clamp(longest(rows.map((row) => row.type ?? "")) + 2, 12, Math.floor(width * 0.34))
    : 0;
  const text = width - 4 - names - types;
  return (
    <Panel>
      <div
        className={`flex flex-row items-center px-4 ${pixels ? "h-8 border-b border-border/30" : "pt-4 pb-4"}`}
      >
        <div className="shrink-0" style={column(names)}>
          <span className={caption}>Name</span>
        </div>
        {hasType ? (
          <div className="shrink-0" style={column(types)}>
            <span className={caption}>Type</span>
          </div>
        ) : null}
        <span className={caption}>Description</span>
      </div>
      {rows.map((row) => {
        const fallback = row.default === undefined ? "" : ` Default ${row.default}.`;
        const lines = Math.max(
          linesOf(row.description + fallback, text, pixels),
          hasType ? Math.ceil((row.type ?? "").length / Math.max(1, types - 2)) : 1,
        );
        return (
          <div
            key={row.name}
            className={`flex flex-row px-4 ${pixels ? "items-center border-b border-border/30 last:border-b-0" : ""}`}
            style={{ minHeight: `${String(lines + 1)}lh` }}
          >
            <div className="shrink-0 pr-2" style={column(names)}>
              <span className={`font-medium text-foreground whitespace-normal ${small}`}>
                {row.name}
              </span>
            </div>
            {hasType ? (
              <div className="shrink-0 pr-2" style={column(types)}>
                <span className="font-mono text-muted-foreground whitespace-normal">
                  {row.type ?? ""}
                </span>
              </div>
            ) : null}
            <div className="flex flex-col flex-1 min-w-0">
              <Rich text={row.description + fallback} className={`text-foreground ${small}`} />
            </div>
          </div>
        );
      })}
    </Panel>
  );
}

function Keys({ keys }: { keys: ComponentDoc["keys"] }): ReactElement {
  const { width, pixels } = useLook();
  const cells = clamp(longest(keys.map((entry) => entry.key)) + 5, 12, Math.floor(width * 0.4));
  return (
    <Panel className={pixels ? "" : "py-4"}>
      {keys.map((entry, at) => (
        <div
          key={entry.key}
          className={`relative flex flex-row px-4 ${pixels ? "items-center min-h-8" : ""}`}
        >
          {at === 0 ? null : <Hairline edge="top" />}
          <div className="flex flex-row shrink-0 pr-2" style={column(cells)}>
            <KeyCap>{entry.key}</KeyCap>
          </div>
          <div className="flex flex-col flex-1 min-w-0">
            <Rich text={entry.action} className={`text-foreground ${pixels ? "text-sm" : ""}`} />
          </div>
        </div>
      ))}
    </Panel>
  );
}

function Accessibility({ a11y }: { a11y: ComponentDoc["a11y"] }): ReactElement {
  const facts: readonly Row[] = [
    { name: "Role", description: a11y.role },
    { name: "Name", description: a11y.name },
    { name: "States", description: a11y.states.join(", ") },
    ...a11y.notes.map((note, at) => ({
      name: at === 0 ? "Notes" : " ".repeat(at),
      description: note,
    })),
  ].filter((fact) => fact.description !== "");
  return <DocTable rows={facts} />;
}

/** A component's own examples, drawn live in a grid: as many columns as leave each 40 cells. */
function Gallery({
  items,
  fill,
}: {
  items: readonly { title: string; label: string; Demo: () => ReactElement }[];
  fill: boolean;
}): ReactElement {
  const { width } = useLook();
  const perRow = fill || items.length === 1 ? 1 : clamp(Math.floor(width / 56), 1, 2);
  const rows = Array.from({ length: Math.ceil(items.length / perRow) }, (_, at) =>
    items.slice(at * perRow, (at + 1) * perRow),
  );
  return (
    <div className="flex flex-col gap-4">
      {rows.map((row, at) => (
        <div key={at} className="flex flex-row gap-[2ch]">
          {row.map(({ title, label, Demo }) => (
            <Panel key={label} label={label} className="flex-1 min-w-0">
              <PanelHead title={title} />
              <div className="flex flex-col flex-1 justify-center px-4 py-4">
                <Demo />
              </div>
            </Panel>
          ))}
          {row.length < perRow ? <div className="flex-1" /> : null}
        </div>
      ))}
    </div>
  );
}

function Preview({
  doc,
  clipboard,
}: {
  doc: ComponentDoc;
  clipboard: Clipboard | undefined;
}): ReactElement {
  const { axes } = doc;
  const fill = doc.stage === "fill";
  const examples = [
    ...(axes === undefined ? [] : [{ title: "In use", label: "In use example", Demo: doc.Demo }]),
    ...(doc.variants ?? []).map(({ title, Demo }) => ({
      title,
      label: `${doc.name} ${title} example`,
      Demo,
    })),
    ...(doc.parts ?? []).map((part) => ({
      title: part.name,
      label: `${part.name} example`,
      Demo: part.Demo,
    })),
  ];
  return (
    <div className="flex flex-col gap-4">
      {axes === undefined ? (
        <Panel label="Example">
          <div
            className={`flex flex-col justify-center min-h-[9lh] px-4 py-4 ${fill ? "" : "items-center"}`}
          >
            {doc.stage === "wide" ? (
              <div className="flex flex-col w-full max-w-[56ch]">
                <doc.Demo />
              </div>
            ) : doc.stage === "center" ? (
              // A row, because a Button or a Calendar stands at the start of a column by itself.
              <div className="flex flex-row justify-center">
                <doc.Demo />
              </div>
            ) : (
              <doc.Demo />
            )}
          </div>
        </Panel>
      ) : (
        <>
          <Playground axes={axes} name={doc.name} clipboard={clipboard} />
          {axes.gridless === true ? null : (
            <Section title="All sizes and states" note={countOf(axes)}>
              <StateGrid axes={axes} name={doc.name} />
            </Section>
          )}
        </>
      )}
      {(doc.parts ?? []).map((part) =>
        part.axes === undefined ? null : (
          <Section
            key={part.slug}
            title={part.axes.gridless === true ? part.name : `${part.name} sizes and states`}
            {...(part.axes.gridless === true ? {} : { note: countOf(part.axes) })}
          >
            {/* A grid cannot show a layer open, so a part that has one gets an example of its own. */}
            {part.axes.opens === true || part.axes.gridless === true ? (
              <Playground
                axes={part.axes}
                name={part.name}
                label={`${part.name} playground`}
                clipboard={clipboard}
              />
            ) : null}
            {part.axes.gridless === true ? null : <StateGrid axes={part.axes} name={part.name} />}
          </Section>
        ),
      )}
      {examples.length === 0 ? null : (
        <Section title="Examples">
          <Gallery items={examples} fill={fill} />
        </Section>
      )}
    </div>
  );
}

function Sources({
  doc,
  clipboard,
}: {
  doc: ComponentDoc;
  clipboard: Clipboard | undefined;
}): ReactElement {
  const samples = [doc, ...(doc.parts ?? [])].flatMap((entry) => [
    { title: entry === doc ? "Usage" : entry.name, source: entry.source },
    ...(entry.variants ?? []).flatMap(({ title, source }) =>
      source === undefined
        ? []
        : [{ title: entry === doc ? title : `${entry.name}, ${title}`, source }],
    ),
  ]);
  return (
    <div className="flex flex-col gap-4">
      {samples.map((sample) => (
        <CodePanel key={sample.title} {...sample} clipboard={clipboard} />
      ))}
    </div>
  );
}

function Reference({ doc }: { doc: ComponentDoc }): ReactElement {
  const entries = [doc, ...(doc.parts ?? [])];
  return (
    <div className="flex flex-col gap-4">
      {entries.flatMap((entry) => {
        const named = (title: string): string =>
          entry === doc ? title : `${entry.name} ${title.toLowerCase()}`;
        return (
          [
            ["Props", entry.props],
            ["Render props", entry.renderProps],
            ["Data attributes", entry.dataAttributes],
          ] as const
        ).flatMap(([title, rows]) =>
          rows.length === 0
            ? []
            : [
                <Section key={named(title)} title={named(title)}>
                  <DocTable rows={rows} />
                </Section>,
              ],
        );
      })}
    </div>
  );
}

function Access({ doc }: { doc: ComponentDoc }): ReactElement {
  const entries = [doc, ...(doc.parts ?? [])];
  return (
    <div className="flex flex-col gap-4">
      {entries.flatMap((entry) => {
        const named = (title: string): string =>
          entry === doc ? title : `${entry.name} ${title.toLowerCase()}`;
        return [
          ...(entry.keys.length === 0
            ? []
            : [
                <Section key={named("Keyboard")} title={named("Keyboard")}>
                  <Keys keys={entry.keys} />
                </Section>,
              ]),
          <Section key={named("Accessibility")} title={named("Accessibility")}>
            <Accessibility a11y={entry.a11y} />
          </Section>,
        ];
      })}
    </div>
  );
}

const VIEWS = [
  { id: "preview", label: "Preview" },
  { id: "code", label: "Code" },
  { id: "props", label: "Props" },
  { id: "access", label: "Keyboard and access" },
] as const;
type View = (typeof VIEWS)[number]["id"];

/** A page this narrow has no room for the last tab's whole name, which stays its accessible name. */
const SHORT_TABS_BELOW = 44;
const SHORT_VIEWS = VIEWS.map((view) =>
  view.id === "access" ? { id: view.id, label: "Keys", name: view.label } : view,
);

/** The tabs of a page: a line under the chosen one with pixels, a fill on cells. */
export function PageTabs<Id extends string>(props: {
  label: string;
  /** `name`: what the tab is called when the label is a short form of it. */
  tabs: readonly { readonly id: Id; readonly label: string; readonly name?: string }[];
  value: Id;
  onChange: (id: Id) => void;
}): ReactElement {
  const { pixels } = useLook();
  return (
    <div className="relative flex flex-row">
      <Hairline edge="bottom" />
      <Tabs
        selectedKey={props.value}
        onSelectionChange={(key) => {
          const next = props.tabs.find((tab) => tab.id === key);
          if (next !== undefined) props.onChange(next.id);
        }}
      >
        <TabList aria-label={props.label} size={pixels ? "default" : "small"} className="gap-0">
          {props.tabs.map((tab) => (
            <Tab
              key={tab.id}
              id={tab.id}
              textValue={tab.label}
              {...(tab.name === undefined ? {} : { "aria-label": tab.name })}
              className={
                pixels
                  ? "px-4 text-muted-foreground data-[hovered]:bg-transparent data-[hovered]:text-foreground data-[selected]:bg-transparent data-[selected]:text-foreground data-[selected]:font-medium"
                  : "text-muted-foreground data-[selected]:bg-secondary data-[selected]:text-secondary-foreground"
              }
            >
              {pixels ? (
                <SelectionIndicator className="absolute inset-x-0 bottom-0 h-4 border-b-2 border-primary" />
              ) : null}
              <span>{tab.label}</span>
            </Tab>
          ))}
        </TabList>
      </Tabs>
    </div>
  );
}

/** Where a page is, its name and what it is for: the same on every page. */
export function PageHead(props: {
  trail?: readonly string[];
  title: string;
  description: string;
  aside?: ReactNode;
}): ReactElement {
  const { pixels } = useLook();
  return (
    <div className="flex flex-col">
      {props.trail === undefined ? null : (
        <span className={pixels ? "text-sm text-muted-foreground" : "text-muted-foreground"}>
          {props.trail.join("  /  ")}
        </span>
      )}
      <div className="flex flex-row items-center justify-between gap-4">
        <Heading level={1} className={pixels ? "text-3xl font-bold" : "font-bold"}>
          {props.title}
        </Heading>
        {props.aside}
      </div>
      {props.description === "" ? null : (
        <div className="flex flex-col max-w-[100ch]">
          <Rich text={props.description} />
        </div>
      )}
    </div>
  );
}

export function DocPage({
  doc,
  clipboard,
}: {
  doc: ComponentDoc;
  clipboard?: Clipboard | undefined;
}): ReactElement {
  const look = useLook();
  // Before the panel's first layout the window width stands in; the measured width replaces it once.
  const measured = useScrollPanelWidth();
  const columns = useRenderContext().viewport.columns;
  const width = Math.min(PAGE_MAX, (measured ?? pageWidth(columns)) - 4);
  const [view, setView] = useState<View>("preview");
  return (
    <LookContext.Provider value={{ ...look, width }}>
      <div
        className="flex flex-col gap-4 py-4"
        style={column(width)}
        {...ROLE.document}
        aria-label={doc.name}
      >
        <PageHead
          trail={["Components", doc.group]}
          title={doc.name}
          description={doc.description}
        />
        <PageTabs
          label={`${doc.name} views`}
          tabs={width < SHORT_TABS_BELOW ? SHORT_VIEWS : VIEWS}
          value={view}
          onChange={setView}
        />
        {view === "preview" ? <Preview doc={doc} clipboard={clipboard} /> : null}
        {view === "code" ? <Sources doc={doc} clipboard={clipboard} /> : null}
        {view === "props" ? <Reference doc={doc} /> : null}
        {view === "access" ? <Access doc={doc} /> : null}
      </div>
    </LookContext.Provider>
  );
}
