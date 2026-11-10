import { useState, type ReactElement } from "react";
import { COMPONENT_DOCS, GROUP_ORDER } from "sytui/_internal/docs";
import {
  Button,
  Heading,
  Input,
  Label,
  Link,
  SearchField,
  ThemeProvider,
  ToggleButton,
  ToggleButtonGroup,
  Toolbar,
  componentThemeCss,
  run,
  type ComponentDoc,
} from "sytui";
import { useClipboard, useRenderContext, type SytuiClipboard } from "@sytui/react";
import { filterDocs } from "./filter.ts";
import { DocPage } from "./page.tsx";
import { THEMES, type ThemeMode } from "./theme.ts";

export { filterDocs } from "./filter.ts";
export { THEMES, type ThemeMode } from "./theme.ts";

/** The viewport width below which the sidebar and the page take turns. */
const NARROW_BELOW = 48;
const MODES: readonly ThemeMode[] = ["dark", "light"];
const BUTTON =
  "px-2 bg-muted text-foreground data-[hovered]:bg-border data-[focus-visible]:underline";

export interface ShowcaseProps {
  /** Where "Copy source" writes; without one it reports that copying needs a terminal. */
  clipboard?: Pick<SytuiClipboard, "write">;
  /** The `slug` of the page shown first; the first component by default. */
  initialSlug?: string;
}

function Sidebar(props: {
  docs: readonly ComponentDoc[];
  filtering: boolean;
  slug: string;
  open: (doc: ComponentDoc) => void;
  className: string;
}): ReactElement {
  const link = (doc: ComponentDoc, mark: boolean): ReactElement => (
    <Link
      key={doc.slug}
      aria-current={doc.slug === props.slug ? "page" : undefined}
      onPress={() => props.open(doc)}
      className={({ isCurrent, isHovered, isFocusVisible }) =>
        `flex flex-row px-2 ${isCurrent ? "bg-primary text-primary-foreground" : "text-foreground"} ${
          isHovered && !isCurrent ? "bg-muted" : ""
        } ${isFocusVisible ? "underline" : ""}`
      }
    >
      {`${mark ? "› " : ""}${doc.name}`}
    </Link>
  );
  const top = props.docs[0];
  return (
    <Toolbar
      orientation="vertical"
      aria-label="Components"
      className={`${props.className} flex flex-col overflow-y-auto`}
    >
      {props.filtering ? (
        props.docs.length === 0 ? (
          <text className="text-muted-foreground px-2">No component matches.</text>
        ) : (
          <>
            <Heading level={2} className="text-primary font-bold px-2">
              {`Results (${String(props.docs.length)}), Enter opens ›`}
            </Heading>
            {props.docs.map((doc) => link(doc, doc === top))}
          </>
        )
      ) : (
        GROUP_ORDER.map((group) => {
          const members = props.docs.filter((doc) => doc.group === group);
          return members.length === 0 ? null : (
            <view key={group} className="flex-col">
              <Heading level={2} className="text-primary font-bold px-2 mt-1">
                {group}
              </Heading>
              {members.map((doc) => link(doc, false))}
            </view>
          );
        })
      )}
    </Toolbar>
  );
}

/** The component documentation app: sidebar by group, filter field, one page per component. */
export function Showcase(props: ShowcaseProps = {}): ReactElement {
  const [slug, setSlug] = useState(props.initialSlug ?? COMPONENT_DOCS[0]?.slug ?? "");
  const [mode, setMode] = useState<ThemeMode>("dark");
  const [query, setQuery] = useState("");
  // Below 48 columns the sidebar replaces the page while the menu is open or a filter is typed.
  const [menuOpen, setMenuOpen] = useState(false);
  const matches = filterDocs(COMPONENT_DOCS, query);
  const filtering = query.trim() !== "";
  const narrow = useRenderContext().viewport.columns < NARROW_BELOW;
  const showNav = !narrow || menuOpen || filtering;
  const showPage = !narrow || !showNav;
  const doc = COMPONENT_DOCS.find((entry) => entry.slug === slug) ?? COMPONENT_DOCS[0];
  const open = (target: ComponentDoc): void => {
    setSlug(target.slug);
    setQuery("");
    setMenuOpen(false);
  };
  return (
    <ThemeProvider theme={THEMES[mode]} mode={mode}>
      <view className="flex flex-col h-full w-full bg-background text-foreground">
        <view className="flex flex-row gap-2 px-2 items-center">
          <Heading level={1} className="text-foreground font-bold">
            SyTUI showcase
          </Heading>
          <Toolbar aria-label="Appearance" className="flex flex-row gap-1 ml-auto">
            {narrow ? (
              <Button onPress={() => setMenuOpen(!menuOpen)} className={BUTTON}>
                Menu
              </Button>
            ) : null}
            <ToggleButtonGroup
              aria-label="Theme"
              disallowEmptySelection
              selectedKeys={[mode]}
              onSelectionChange={(keys) => {
                const next = MODES.find((candidate) => keys.has(candidate));
                if (next !== undefined) setMode(next);
              }}
            >
              {MODES.map((candidate) => (
                <ToggleButton key={candidate} id={candidate}>
                  {candidate}
                </ToggleButton>
              ))}
            </ToggleButtonGroup>
          </Toolbar>
        </view>
        <SearchField
          autoFocus
          aria-label="Filter components"
          value={query}
          onChange={setQuery}
          onSubmit={() => {
            const first = matches[0];
            if (first !== undefined) open(first);
          }}
          className="flex-col px-2"
        >
          <view className="flex flex-row gap-1">
            <Label>Filter</Label>
            <Input
              placeholder="type a name, Enter opens the first match"
              className="flex-1 bg-muted px-1 data-[focus-visible]:underline"
            />
          </view>
        </SearchField>
        <view className="flex flex-row flex-1 min-h-0">
          {showNav ? (
            <Sidebar
              docs={matches}
              filtering={filtering}
              slug={doc?.slug ?? ""}
              open={open}
              className={narrow ? "w-full" : "w-[26ch] shrink-0"}
            />
          ) : null}
          {showPage ? (
            <view className="flex flex-col flex-1 min-w-0 overflow-y-auto px-2">
              {doc === undefined ? null : <DocPage doc={doc} clipboard={props.clipboard} />}
            </view>
          ) : null}
        </view>
        <text className="text-muted-foreground px-2">
          Tab moves between regions, arrows inside the list, Enter opens, Ctrl+C quits
        </text>
      </view>
    </ThemeProvider>
  );
}

function RunningShowcase(props: ShowcaseProps): ReactElement {
  return <Showcase {...props} clipboard={useClipboard()} />;
}

/** Start the showcase on the terminal; resolves when the app exits. */
export async function runShowcase(
  props: ShowcaseProps = {},
): ReturnType<ReturnType<typeof run>["waitUntilExit"]> {
  return run(<RunningShowcase {...props} />, {
    tailwind: { theme: componentThemeCss() },
  }).waitUntilExit();
}
