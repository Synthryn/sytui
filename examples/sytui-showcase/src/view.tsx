import { useSyncExternalStore, type ReactElement } from "react";
import {
  AppShell,
  Button,
  Column,
  Navbar,
  Progress,
  Row,
  Sidebar,
  StatusBar,
  Text,
  useRenderContext,
} from "@sytui/react";
import { cx } from "sytui/ui";
import type { ShowcaseControllers, ShowcaseState } from "./index.tsx";
import type { ShowcaseStore } from "./store.ts";
import { DashboardPage } from "./dashboard.tsx";
import { CustomizePage } from "./customize.tsx";
import {
  ActionsPage,
  CodePage,
  DataPage,
  FeedbackPage,
  FormsPage,
  NavigationPage,
  Overlays,
} from "./gallery.tsx";

export const PAGES = Object.freeze([
  "dashboard",
  "actions",
  "forms",
  "data",
  "code",
  "feedback",
  "navigation",
  "customize",
] as const);
export type ShowcasePage = (typeof PAGES)[number];

const NAV: readonly {
  readonly heading: string;
  readonly pages: readonly (readonly [ShowcasePage, string])[];
}[] = [
  { heading: "Overview", pages: [["dashboard", "Dashboard"]] },
  {
    heading: "Components",
    pages: [
      ["actions", "Actions"],
      ["forms", "Forms"],
      ["data", "Data display"],
      ["code", "Code"],
      ["feedback", "Feedback"],
      ["navigation", "Navigation"],
    ],
  },
  { heading: "Guides", pages: [["customize", "Customization"]] },
];

const SIDEBAR_WIDTH = 24;

interface ShowcaseViewProps {
  readonly store: ShowcaseStore<ShowcaseState>;
  readonly controllers: ShowcaseControllers;
}

/** The whole showcase as one React component over its store and controllers. */
export function ShowcaseView({ store, controllers }: ShowcaseViewProps): ReactElement {
  const { state } = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
  const { viewport } = useRenderContext();
  const columns = viewport.columns;
  const narrow = columns < 40;
  const drawerMountedOpen = state.drawerOpen && narrow && viewport.rows > 2;
  const content = narrow ? columns : columns - sidebarWidth(columns);
  return (
    <AppShell
      id="showcase"
      label="sytui showcase"
      columns={columns}
      style={{
        layout: {
          width: { kind: "cells", value: columns },
          height: { kind: "cells", value: viewport.rows },
        },
      }}
      navbar={<ShowcaseNavbar columns={columns} />}
      sidebar={<ShowcaseSidebar page={state.page} />}
      sidebarLabel={narrow ? "nav" : "catalogue navigation"}
      sidebarWidth={sidebarWidth(columns)}
      sidebarNarrowMode="drawer"
      sidebarOpen={state.drawerOpen}
      sidebarToggleCommandId="showcase.drawer.open"
      sidebarCloseCommandId="showcase.drawer.close"
      statusBar={<ShowcaseStatusBar state={state} columns={columns} />}
      className={cx("col fg-text", !drawerMountedOpen && "bg-canvas", narrow && "overflow-clip")}
    >
      {columns <= 20 ? (
        <CompactMain state={state} columns={columns} />
      ) : (
        <ShowcasePageView state={state} controllers={controllers} columns={content - 2} />
      )}
      <Overlays state={state} controllers={controllers} />
    </AppShell>
  );
}

interface PageViewProps {
  readonly state: ShowcaseState;
  readonly controllers: ShowcaseControllers;
  readonly columns: number;
}

function ShowcasePageView(props: PageViewProps): ReactElement {
  switch (props.state.page) {
    case "dashboard":
      return <DashboardPage {...props} />;
    case "actions":
      return <ActionsPage {...props} />;
    case "forms":
      return <FormsPage {...props} />;
    case "data":
      return <DataPage {...props} />;
    case "code":
      return <CodePage {...props} />;
    case "feedback":
      return <FeedbackPage {...props} />;
    case "navigation":
      return <NavigationPage {...props} />;
    case "customize":
      return <CustomizePage state={props.state} columns={props.columns} />;
  }
}

function sidebarWidth(columns: number): number {
  return columns >= 40 && columns < 80 ? 16 : SIDEBAR_WIDTH;
}

function ShowcaseNavbar({ columns }: { readonly columns: number }): ReactElement {
  return (
    <Navbar columns={columns} label="showcase navigation" className="row gap-2 px-1 bg-surface">
      <Row className="row gap-1">
        <Text text="◆" className="fg-accent" />
        <Text
          text={columns < 40 ? "SyTUI" : "SyTUI showcase"}
          weight="bold"
          className="fg-heading"
        />
      </Row>
      <Button
        id="showcase.palette-button"
        label="open command palette"
        commandId="showcase.palette.open"
        bindings={[
          {
            commandId: "showcase.palette.open",
            title: "open command palette",
            keyboardRoutes: [{ keys: ["Control+K", "P"] }],
            pointerRoutes: [{ gesture: "activate", button: "primary" }],
          },
        ]}
        variant="ghost"
        className="p-0 px-1 border-0 rounded-md bg-selection justify-start"
        style={{
          layout: {
            height: { kind: "cells", value: 1 },
            width: { kind: "cells", value: columns < 40 ? 8 : columns < 60 ? 14 : 42 },
          },
        }}
      >
        <Text
          text={columns < 40 ? "Find" : columns < 60 ? "Search" : "Search everything…   Ctrl K"}
          className="fg-muted"
        />
      </Button>
      {columns < 120 ? null : (
        <Text text={`${String(columns)} columns · sample data`} className="fg-muted" />
      )}
    </Navbar>
  );
}

function ShowcaseSidebar({ page }: { readonly page: ShowcasePage }): ReactElement {
  return (
    <Sidebar label="catalogue navigation" className="col gap-1 p-1 bg-surface">
      {NAV.map((group) => (
        <Column key={group.heading} label={group.heading} className="col">
          <Text text={group.heading} className="fg-muted" />
          {group.pages.map(([id, name]) => (
            <Button
              key={id}
              id={`showcase.nav.${id}`}
              label={name}
              variant="ghost"
              commandId={`showcase.page.${id}`}
              semantics={{ role: "button", state: { selected: page === id } }}
              className={cx(
                "row px-1 border-0 rounded-md justify-start hover:fg-heading focus:border-focus",
                page === id ? "bg-selection fg-heading" : "bg-transparent fg-text",
              )}
            >
              <Text text={name} />
            </Button>
          ))}
        </Column>
      ))}
    </Sidebar>
  );
}

function ShowcaseStatusBar({
  state,
  columns,
}: {
  readonly state: ShowcaseState;
  readonly columns: number;
}): ReactElement {
  return (
    <StatusBar
      label="showcase status"
      columns={columns}
      compact={columns < 80}
      items={[
        { id: "status.state", label: "state", value: state.status, tone: "success" },
        {
          id: "status.progress",
          label: "progress",
          value: `${String(state.progress)}%`,
          tone: "accent",
        },
        ...(columns < 80
          ? []
          : [{ id: "status.page", label: "page", value: state.page, tone: "muted" as const }]),
        ...(columns < 40
          ? []
          : [
              {
                id: "status.size",
                label: "size",
                value: `${String(columns)} columns`,
                tone: "muted" as const,
              },
            ]),
      ]}
    />
  );
}

function CompactMain({
  state,
  columns,
}: {
  readonly state: ShowcaseState;
  readonly columns: number;
}): ReactElement {
  return (
    <Column label="showcase content" className="col overflow-clip">
      <Text text={`page ${state.page}`} className="fg-heading bold" />
      <Progress
        label="progress"
        value={state.progress}
        columns={columns}
        width={Math.max(4, columns - 2)}
        className="fg-accent"
      />
      <Button label="advance progress" commandId="showcase.progress">
        <Text text={`advance ${String(state.progress)}%`} />
      </Button>
    </Column>
  );
}
