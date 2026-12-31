import { useRef, type ReactElement, type ReactNode, type RefObject } from "react";
import {
  Button,
  Group,
  Icon,
  Input,
  ListBox,
  ListBoxItem,
  Popover,
  ScrollPanel,
  SearchField,
  Select,
  SelectValue,
  Toolbar,
  type DirectHandle,
  type LinkProps,
  type SytuiEnvironment,
} from "@synthryn/sytui";
import { CAPTION, Hairline, KeyCap, NavLink, QuietScroll, useLook } from "./chrome.tsx";
import type { ComponentDoc } from "./docs/shared/doc.ts";
import type { AppPage } from "./app-page.ts";
import { GROUP_ORDER } from "./docs/docs-registry.ts";
import { THEME_IDS, THEME_INFO, type ThemeMode } from "./theme.ts";

export type Entry = ComponentDoc | AppPage;
export type PageKey = NonNullable<LinkProps["onKeyDown"]>;

/** The four parts of the showcase, as the top bar names them. */
const PLACES = [
  { id: "Start", label: "Overview" },
  { id: "Components", label: "Components" },
  { id: "Workflows", label: "Blocks" },
  { id: "Tools", label: "Tools" },
] as const;
export type Place = (typeof PLACES)[number]["id"];

export const placeOf = (entry: Entry | undefined): Place =>
  entry === undefined || !("Page" in entry) ? "Components" : entry.group;

/** From this many columns the component list stands beside the page. */
export const SIDEBAR_FROM = 110;
const SIDEBAR_WIDTH = "w-[27ch] shrink-0";
/** From this many columns every control of the bar has room. */
const FULL_BAR_FROM = 124;
/** Below this many columns only Menu and the search field stay in the bar. */
const TINY_BELOW = 72;
/** A window this low gives its rows to the page. */
const LOW_BELOW = 40;
/** From here the bar has room for the places; below it they head the menu. */
const PLACES_FROM = 96;
/** A window this low also gives up the free row above the bar. */
const TIGHT_BELOW = 28;

function Brand(): ReactElement {
  const { pixels } = useLook();
  if (!pixels) return <span className="font-bold text-foreground">SyTUI</span>;
  return (
    <div className="flex flex-row items-center gap-1 shrink-0">
      <div className="flex flex-row items-center justify-center h-8 w-[4ch] rounded-md bg-linear-to-br from-indigo-400 to-indigo-700">
        <span className="font-bold text-white">S</span>
      </div>
      <span className="font-semibold text-foreground">SyTUI</span>
    </div>
  );
}

export function PlaceNav(props: {
  place: Place;
  go: (place: Place) => void;
  onKeyDown: PageKey;
  vertical?: boolean;
}): ReactElement {
  const { pixels } = useLook();
  return (
    <Toolbar
      aria-label="Places"
      orientation={props.vertical === true ? "vertical" : "horizontal"}
      className="gap-0"
    >
      {PLACES.map((place) => (
        <NavLink
          key={place.id}
          label={place.label}
          isCurrent={place.id === props.place}
          onPress={() => props.go(place.id)}
          onKeyDown={props.onKeyDown}
          className={pixels ? "h-8 px-3 rounded-md text-sm" : "px-2"}
        />
      ))}
    </Toolbar>
  );
}

const SHOWN_RESULTS = 9;

/** The search field and, while something is typed, its results in a list under it. */
export function Search(props: {
  query: string;
  results: readonly Entry[];
  picked: number;
  change: (query: string) => void;
  open: (entry: Entry) => void;
  onKeyDown: PageKey;
  /** Moves the chosen result up (-1) or down (1). */
  step: (by: number) => void;
  fieldRef: RefObject<DirectHandle | null>;
  className: string;
}): ReactElement {
  const { pixels } = useLook();
  const { results, picked, fieldRef } = props;
  const from = Math.max(0, Math.min(picked - SHOWN_RESULTS + 1, results.length - SHOWN_RESULTS));
  const typed = props.query.trim() !== "";
  return (
    <div className={`relative flex flex-col ${props.className}`}>
      <SearchField
        aria-label="Search components"
        value={props.query}
        onChange={props.change}
        onSubmit={() => {
          const chosen = results[picked];
          if (chosen !== undefined) props.open(chosen);
        }}
      >
        <Group
          size={pixels ? "default" : "small"}
          className={pixels ? "px-2 inset-ring-border/40 bg-card" : ""}
        >
          <Icon name="search" className="text-muted-foreground" />
          <Input
            placeholder="Search"
            ref={fieldRef}
            className={pixels ? "text-sm" : ""}
            onKeyDown={(event) => {
              const by = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
              if (by === 0) return props.onKeyDown(event);
              event.preventDefault();
              props.step(by);
            }}
          />
          {typed || !pixels ? null : <KeyCap>/</KeyCap>}
        </Group>
      </SearchField>
      {typed ? (
        <div
          className={`absolute top-full right-0 z-50 flex flex-col w-full min-w-[32ch] bg-popover ${pixels ? "mt-2 rounded-lg inset-ring-1 inset-ring-border/50 shadow-xl py-2" : ""}`}
        >
          {results.length === 0 ? (
            <span className="px-3 text-muted-foreground">No component matches.</span>
          ) : null}
          {results.slice(from, from + SHOWN_RESULTS).map((entry, at) => (
            <div key={entry.slug} className={`flex flex-col ${pixels ? "px-1" : ""}`}>
              <NavLink
                label={entry.name}
                isCurrent={from + at === picked}
                onPress={() => props.open(entry)}
                onKeyDown={props.onKeyDown}
                className={pixels ? "px-2 rounded-sm" : "px-2"}
              />
            </div>
          ))}
          {results.length === 0 ? null : (
            <span className={`px-3 ${pixels ? CAPTION : "text-muted-foreground"}`}>
              {`${String(results.length)} found, Enter opens`}
            </span>
          )}
        </div>
      ) : null}
    </div>
  );
}

export function ThemeSelect(props: {
  mode: ThemeMode;
  setMode: (mode: ThemeMode) => void;
}): ReactElement {
  const { pixels } = useLook();
  return (
    <Select
      aria-label="Theme"
      size={pixels ? "default" : "small"}
      selectedKey={props.mode}
      onSelectionChange={(key) => {
        const next = THEME_IDS.find((candidate) => candidate === key);
        if (next !== undefined) props.setMode(next);
      }}
    >
      <Button className={pixels ? "px-3 inset-ring-border/40 text-sm" : ""}>
        <SelectValue />
        <Icon name="chevron-down" className="text-muted-foreground" />
      </Button>
      <Popover>
        <ListBox aria-label="Themes">
          {THEME_IDS.map((id) => (
            <ListBoxItem key={id} id={id} textValue={THEME_INFO[id].name}>
              {THEME_INFO[id].name}
            </ListBoxItem>
          ))}
        </ListBox>
      </Popover>
    </Select>
  );
}

export function TopBar(props: {
  columns: number;
  rows: number;
  place: Place;
  go: (place: Place) => void;
  navKey: PageKey;
  toggleMenu: (() => void) | undefined;
  search: ReactElement;
  route: ReactNode;
  theme: ReactNode;
}): ReactElement {
  const { pixels } = useLook();
  const tiny = props.columns < TINY_BELOW;
  const full = props.columns >= FULL_BAR_FROM;
  // Where controls take two rows, a bar of four leaves an even number free: half a row is rounded
  // one way for a box and another for text left to the terminal, and the two halves stand apart.
  const height = props.rows < TIGHT_BELOW ? "pb-4" : pixels ? "h-[4lh]" : "py-4";
  return (
    <div className={`relative z-40 flex flex-row items-center gap-[2ch] px-4 ${height}`}>
      <Hairline edge="bottom" />
      {props.toggleMenu === undefined ? null : (
        <Button
          size={pixels ? "icon" : "small"}
          variant="secondary"
          aria-label="Menu"
          onPress={props.toggleMenu}
          onKeyDown={props.navKey}
        >
          <Icon name="menu" />
        </Button>
      )}
      {tiny ? null : <Brand />}
      {props.columns < PLACES_FROM ? null : (
        <PlaceNav place={props.place} go={props.go} onKeyDown={props.navKey} />
      )}
      {tiny ? null : <div className="flex-1" />}
      {props.search}
      {full ? props.route : null}
      {tiny ? null : props.theme}
    </div>
  );
}

/** The component list, by group. */
export function Sidebar(props: {
  entries: readonly Entry[];
  slug: string;
  open: (entry: Entry) => void;
  onKeyDown: PageKey;
  theme: Readonly<Record<string, string>>;
  /** Shown above the list where the sidebar is the whole menu. */
  head?: ReactNode;
}): ReactElement {
  const { pixels } = useLook();
  const list = useRef<DirectHandle>(null);
  const current = useRef<DirectHandle>(null);
  // Opening a page by search leaves its link wherever the list was scrolled: bring it into view,
  // again while the layout settles, until the reader scrolls.
  const revealed = useRef<{ slug: string; row: number } | null>(null);
  const bringIntoView = (): void => {
    const view = list.current?.getRect() ?? null;
    const item = current.current?.getRect() ?? null;
    const scroll = list.current?.getScroll() ?? null;
    if (view === null || item === null || scroll === null) return;
    const last = revealed.current;
    if (last?.slug === props.slug && last.row !== scroll.offset.row) return;
    let row = scroll.offset.row;
    const margin = Math.min(3, Math.floor(view.height / 4));
    const at = item.row - view.row;
    if (at < margin || at + item.height > view.height - margin) {
      row = Math.max(0, row + at - Math.floor((view.height - item.height) / 2));
      list.current?.scrollTo(row);
    }
    revealed.current = { slug: props.slug, row };
  };
  const groups = GROUP_ORDER.map((group) => ({
    group,
    members: props.entries.filter((entry) => entry.group === group),
  })).filter(({ members }) => members.length > 0);
  const links = (
    <Toolbar
      orientation="vertical"
      aria-label="Components"
      className="flex flex-col w-full gap-4 px-2 py-4"
    >
      {props.head}
      {groups.map(({ group, members }) => (
        <div key={group} className="flex flex-col">
          <span
            role="heading"
            aria-label={group}
            className={
              pixels
                ? "px-2 text-xs font-medium text-muted-foreground"
                : "px-2 font-bold text-foreground"
            }
          >
            {group}
          </span>
          {members.map((entry) => (
            <div
              key={entry.slug}
              {...(entry.slug === props.slug
                ? { ref: current, onLayoutChange: bringIntoView }
                : {})}
              className="flex flex-col"
            >
              <NavLink
                label={entry.name}
                isCurrent={entry.slug === props.slug}
                onPress={() => props.open(entry)}
                onKeyDown={props.onKeyDown}
                className={pixels ? "px-2 rounded-sm text-sm" : "px-2"}
              />
            </div>
          ))}
        </div>
      ))}
    </Toolbar>
  );
  return (
    <div
      className={`relative flex flex-row min-h-0 ${props.head === undefined ? SIDEBAR_WIDTH : "w-full"}`}
    >
      <Hairline edge="right" />
      <QuietScroll
        theme={props.theme}
        thumb={props.theme["--color-secondary"] ?? ""}
        renderPanel={(children) => (
          <ScrollPanel ref={list} contentKey="sidebar">
            {children}
          </ScrollPanel>
        )}
      >
        {links}
      </QuietScroll>
    </div>
  );
}

const KEYS: readonly (readonly [key: string, does: string, from: number])[] = [
  ["/", "search", 0],
  ["Tab", "move", 0],
  ["Enter", "open", 60],
  ["PgUp PgDn", "scroll", 104],
  ["Ctrl C", "quit", 0],
];

/** The keys that work everywhere, and what the terminal draws. */
export function Footer(props: {
  columns: number;
  rows: number;
  environment: SytuiEnvironment | undefined;
  route: ReactNode;
  reason: string | null;
}): ReactElement {
  const { pixels } = useLook();
  const small = `shrink-0 whitespace-nowrap text-muted-foreground ${pixels ? "text-sm" : ""}`;
  // Key caps need the half row above and below them that only the taller bar has.
  const tall = pixels && props.rows >= LOW_BELOW;
  return (
    <div
      className={`relative flex flex-row items-center px-4 ${props.columns < 110 ? "gap-[2ch]" : "gap-[3ch]"} ${tall ? "h-8" : "h-4"}`}
    >
      <Hairline edge="top" />
      {KEYS.filter(([, , from]) => props.columns >= from).map(([key, does]) => (
        <div key={key} className="flex flex-row items-center gap-1 shrink-0">
          {tall ? (
            <KeyCap>{key}</KeyCap>
          ) : (
            <span className={`font-bold text-foreground ${pixels ? "text-sm" : ""}`}>{key}</span>
          )}
          <span className={small}>{does}</span>
        </div>
      ))}
      <div className="flex-1" />
      {props.reason === null || props.columns < 90 ? null : (
        // The note gives way first: the switch and the size stay in the window.
        <span className={`min-w-0 truncate text-muted-foreground ${pixels ? "text-sm" : ""}`}>
          {props.reason}
        </span>
      )}
      {props.columns < FULL_BAR_FROM && props.columns >= TINY_BELOW ? props.route : null}
      {props.columns < TINY_BELOW ? null : (
        <span className={small}>{`${String(props.columns)} × ${String(props.rows)}`}</span>
      )}
    </div>
  );
}
