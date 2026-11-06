import type { ReactElement } from "react";
import {
  ActionBar,
  Alert,
  Chip,
  CommandPalette,
  Badge,
  Button,
  Card,
  Checkbox,
  CodeBlock,
  ConfirmDialog,
  Dialog,
  Diff,
  Drawer,
  GlyphIcon,
  Input,
  Kbd,
  NavList,
  Popover,
  Progress,
  RadioCard,
  SearchField,
  SegmentedControl,
  Select,
  StatusLine,
  Stepper,
  Steps,
  Switch,
  SwatchGroup,
  Table,
  Tabs,
  Text,
  Toast,
  Toggle,
} from "@sytui/react";
import type { ShowcaseControllers, ShowcaseState } from "./index.tsx";
import {
  DENSITIES,
  DIFF_AFTER,
  DIFF_BEFORE,
  FONT_SIZE_RANGE,
  JOB_COLUMNS,
  JOB_ROWS,
  NAV_ITEMS,
  PALETTE_ITEMS,
  SNIPPET_CODE,
  STEPS,
  TAB_ITEMS,
  TAB_PANELS,
  THEME_CARDS,
} from "./data.ts";
import { Demo, Line, Page, Split } from "./ui.tsx";

interface PageProps {
  readonly state: ShowcaseState;
  readonly controllers: ShowcaseControllers;
  /** Columns available to the page. */
  readonly columns: number;
}

const SWATCH_COLORS = [
  { id: "orange", color: "#e8603c", label: "Orange", commandId: "showcase.swatch.orange" },
  { id: "violet", color: "#8b7cf6", label: "Violet", commandId: "showcase.swatch.violet" },
  { id: "emerald", color: "#34d399", label: "Emerald", commandId: "showcase.swatch.emerald" },
  { id: "sky", color: "#38bdf8", label: "Sky", commandId: "showcase.swatch.sky" },
] as const;

const THEME_DESCRIPTIONS = {
  midnight: "Deep blue canvas",
  paper: "Warm light surface",
  mono: "No color, all cues",
} as const;

export function ActionsPage({ state, columns }: PageProps): ReactElement {
  return (
    <Page title="Actions" description="Buttons, toggles, badges and keycaps for every command.">
      <Split columns={columns}>
        <Demo title="Button" description="Primary, secondary, ghost and danger.">
          <Line>
            <Button label="Deploy" variant="primary" commandId="showcase.progress">
              <Text text="Deploy" />
            </Button>
            <Button label="Review" variant="secondary" commandId="showcase.dialog.open">
              <Text text="Review" />
            </Button>
            <Button label="Snooze" variant="ghost" commandId="showcase.toast.open">
              <Text text="Snooze" />
            </Button>
            <Button label="Roll back" variant="danger" commandId="showcase.dialog.open">
              <Text text="Roll back" />
            </Button>
          </Line>
          <Line>
            <Button label="Unavailable" variant="secondary" disabled commandId="showcase.progress">
              <Text text="Disabled" />
            </Button>
            <Button label="Search" variant="secondary" commandId="showcase.palette.open">
              <Line>
                <Text text="Search" />
                <Kbd keys={["Ctrl", "K"]} size="sm" />
              </Line>
            </Button>
          </Line>
        </Demo>
        <Demo title="Toggle" description="A pressed state you own; default and outline.">
          <Line>
            <Toggle label="Bold" pressed={state.bold} commandId="showcase.bold.toggle" />
            <Toggle
              label="Italic"
              pressed={state.italic}
              variant="outline"
              commandId="showcase.italic.toggle"
            />
            <Toggle label="Locked" disabled variant="outline" />
          </Line>
          <Text
            text={`bold ${state.bold ? "on" : "off"} · italic ${state.italic ? "on" : "off"}`}
            className="fg-muted"
          />
        </Demo>
      </Split>
      <Split columns={columns}>
        <Demo title="Badge and chip" description="Engine badges, then kit chips by tone and size.">
          <Line>
            <Badge label="default" />
            <Badge label="accent" tone="accent" />
            <Badge label="success" tone="success" />
            <Badge label="warning" tone="warning" />
            <Badge label="danger" tone="danger" />
          </Line>
          <Line>
            <Badge label="inbox" count={7} variant="count" />
            <Badge label="alerts" count={240} variant="count" maxCount={99} />
            {state.chipOpen ? (
              <Chip
                label="profiles.ts"
                tone="accent"
                icon={<GlyphIcon name="file" fallback="f" />}
                removeLabel="remove profiles.ts"
                removeCommandId="showcase.chip.remove"
              />
            ) : (
              <Button label="restore chip" variant="ghost" commandId="showcase.chip.restore">
                <Text text="+ restore chip" />
              </Button>
            )}
          </Line>
          <Line>
            <Chip label="default" />
            <Chip label="success" tone="success" />
            <Chip label="warning" tone="warning" size="sm" />
            <Chip label="danger" tone="danger" size="sm" />
          </Line>
        </Demo>
        <Demo title="Kbd" description="Keycaps sit quietly beside labels.">
          <Line>
            <Kbd keys={["Ctrl", "K"]} />
            <Text text="open the palette" className="fg-muted" />
          </Line>
          <Line>
            <Kbd keys={["Ctrl", "Shift", "P"]} size="sm" />
            <Text text="small keycaps" className="fg-muted" />
          </Line>
        </Demo>
      </Split>
    </Page>
  );
}

export function FormsPage({ state, controllers, columns }: PageProps): ReactElement {
  return (
    <Page title="Forms" description="Inputs and choices; the caller owns every value.">
      <Split columns={columns}>
        <Demo dense title="Input" description="Text, placeholder and an invalid state.">
          <Input
            id="showcase.name"
            controller={controllers.displayName}
            label="display name"
            placeholder="name"
          />
          <Input
            id="showcase.email"
            label="email"
            placeholder="you@example.com"
            invalid
            error="enter a valid address"
          />
        </Demo>
        <Demo dense title="Select" description="A themed dropdown over a list controller.">
          <Select
            id="showcase.select"
            label="theme select"
            items={[
              { id: "dark", label: "dark", commandId: "showcase.select.select" },
              { id: "light", label: "light", commandId: "showcase.select.select" },
              { id: "system", label: "system", commandId: "showcase.select.select" },
            ]}
            open={state.selectOpen}
            controller={controllers.select}
            selectedId={
              controllers.select.snapshot.items[controllers.select.snapshot.activeIndex]?.id ??
              "dark"
            }
            openCommandId="showcase.select.open"
            closeCommandId="showcase.select.close"
            selectCommandId="showcase.select.select"
          />
        </Demo>
      </Split>
      <Split columns={columns}>
        <Demo dense title="Switch, checkbox and segmented control">
          <Switch
            label="live updates"
            checked={state.switchOn}
            commandId="showcase.switch.toggle"
          />
          <Checkbox label="include diagnostics" checked commandId="showcase.form.submit" />
          <SegmentedControl
            label="density"
            activeId={state.density}
            items={DENSITIES.map((id) => ({
              id,
              label: id,
              commandId: `showcase.density.${id}`,
            }))}
          />
        </Demo>
        <Demo dense title="Stepper and swatches" description="Number steppers and color tiles.">
          <Line>
            <Stepper
              label="font size"
              className="items-center"
              value={state.fontSize}
              min={FONT_SIZE_RANGE.min}
              max={FONT_SIZE_RANGE.max}
              decrementCommandId="showcase.font-size.decrement"
              incrementCommandId="showcase.font-size.increment"
            />
            <Text text="px" className="fg-muted" />
          </Line>
          <SwatchGroup
            items={SWATCH_COLORS}
            selectedId={state.swatch}
            customCommandId="showcase.progress"
          />
        </Demo>
      </Split>
      <Demo dense title="RadioCard" description="Whole-card options; each carries a preview.">
        <Split columns={columns}>
          {THEME_CARDS.map((id) => (
            <RadioCard
              key={id}
              label={id[0]?.toUpperCase() + id.slice(1)}
              description={THEME_DESCRIPTIONS[id]}
              selected={state.theme === id}
              commandId={`showcase.theme-card.${id}`}
            />
          ))}
        </Split>
      </Demo>
    </Page>
  );
}

export function DataPage({ state, controllers, columns }: PageProps): ReactElement {
  const activeTab = controllers.tabs.snapshot.items[controllers.tabs.snapshot.activeIndex]?.id;
  return (
    <Page title="Data display" description="Cards, tabs, tables and progress.">
      <Split columns={columns}>
        <Demo title="Tabs" description="Arrow keys move between sections.">
          <Tabs
            label="sections"
            items={TAB_ITEMS.map((item) => ({
              ...item,
              panel: <Text text={TAB_PANELS[item.id] ?? ""} className="fg-muted" />,
            }))}
            activeId={activeTab ?? "overview"}
            controller={controllers.tabs}
          />
        </Demo>
        <Demo title="Progress" description="Determinate, with a value readout.">
          <Progress label="rollout" value={state.progress} width={30} className="fg-accent" />
          <Progress label="build" value={100} width={30} className="fg-success" />
          <Progress label="queued" indeterminate width={30} />
        </Demo>
      </Split>
      <Split columns={columns}>
        <Demo title="Table" description="Select a row with keys or the pointer.">
          <Table
            label="job table"
            columns={JOB_COLUMNS}
            rows={JOB_ROWS}
            selectedId={controllers.jobs.snapshot.items[controllers.jobs.snapshot.activeIndex]?.id}
            controller={controllers.jobs}
            viewportColumns={Math.max(64, Math.floor((columns - 27) / (columns >= 96 ? 2 : 1)) - 6)}
            navigation
          />
        </Demo>
        <Demo title="Card" description="Radius and elevation steps; cells keep square borders.">
          <Line>
            <Card label="small card" radius="sm" elevation="none" className="p-1 border-border">
              <Text text="radius sm" className="fg-muted" />
            </Card>
            <Card label="large card" radius="2xl" elevation="md" className="p-1 border-border">
              <Text text="radius 2xl" className="fg-muted" />
            </Card>
          </Line>
        </Demo>
      </Split>
    </Page>
  );
}

export function CodePage({ columns }: PageProps): ReactElement {
  return (
    <Page title="Code" description="Highlighted source with line numbers, and unified diffs.">
      <Split columns={columns}>
        <Demo title="CodeBlock" description="typescript, line numbers on.">
          <CodeBlock
            label="typescript example"
            language="typescript"
            code={SNIPPET_CODE}
            showLineNumbers
            lineNumberStart={42}
            maxLines={8}
            columns={Math.max(24, Math.floor((columns - 27) / (columns >= 96 ? 2 : 1)) - 6)}
          />
        </Demo>
        <Demo title="Diff" description="Removed and added rows with numbers.">
          <Diff
            intraline={false}
            label="change preview"
            before={DIFF_BEFORE}
            after={DIFF_AFTER}
            showLineNumbers
            columns={Math.max(24, Math.floor((columns - 27) / (columns >= 96 ? 2 : 1)) - 6)}
            maxLines={10}
          />
        </Demo>
      </Split>
    </Page>
  );
}

export function FeedbackPage({ columns }: PageProps): ReactElement {
  return (
    <Page title="Feedback" description="Alerts, toasts and the overlays that interrupt.">
      <Split columns={columns}>
        <Demo title="Alert" description="Inline messages in four tones.">
          <Alert
            label="info alert"
            title="Heads up"
            message="a new release is available"
            tone="info"
          />
          <Alert label="success alert" title="Saved" message="preferences updated" tone="success" />
          <Alert
            label="warning alert"
            title="Slow"
            message="the build took 4 minutes"
            tone="warning"
          />
        </Demo>
        <Demo title="Overlays" description="Open each one; Escape closes it.">
          <Line>
            <Button label="open toast" variant="secondary" commandId="showcase.toast.open">
              <Text text="Toast" />
            </Button>
            <Button
              label="open dialog sample"
              variant="secondary"
              commandId="showcase.sample-dialog.open"
            >
              <Text text="Dialog" />
            </Button>
            <Button
              label="open drawer sample"
              variant="secondary"
              commandId="showcase.sample-drawer.open"
            >
              <Text text="Drawer" />
            </Button>
          </Line>
          <Line>
            <Button label="open popover" variant="secondary" commandId="showcase.popover.open">
              <Text text="Popover" />
            </Button>
            <Button
              label="open confirmation dialog"
              variant="danger"
              commandId="showcase.dialog.open"
            >
              <Text text="Confirm" />
            </Button>
          </Line>
        </Demo>
      </Split>
    </Page>
  );
}

export function NavigationPage({ state, columns }: PageProps): ReactElement {
  return (
    <Page title="Navigation" description="Sidebar rows, progress steps, search and footers.">
      <Split columns={columns}>
        <Demo dense title="NavList" description="Icon, label, count and a selected row.">
          <NavList
            label="sample navigation"
            items={NAV_ITEMS.map((item) => ({
              ...item,
              ...(item.id === "files"
                ? { badge: <Chip label="new" tone="accent" size="sm" /> }
                : {}),
            }))}
            selectedId={state.nav}
          />
        </Demo>
        <Demo title="Steps" description="Done, current and upcoming.">
          <Steps steps={STEPS} current={state.step} />
          <Line>
            <Button
              label="previous step"
              variant="ghost"
              commandId="showcase.step.previous"
              disabled={state.step <= 0}
            >
              <Text text="Back" />
            </Button>
            <Button
              label="next step"
              variant="secondary"
              commandId="showcase.step.next"
              disabled={state.step >= STEPS.length}
            >
              <Text text="Next" />
            </Button>
          </Line>
        </Demo>
      </Split>
      <Split columns={columns}>
        <Demo dense title="SearchField" description="A button that opens search.">
          <SearchField
            placeholder="Search everything…"
            keys={["Ctrl", "K"]}
            commandId="showcase.palette.open"
          />
        </Demo>
        <Demo
          dense
          title="StatusLine"
          description="Low priority truncates first."
        >
          <StatusLine
            columns={Math.max(24, Math.floor(columns * 0.35))}
            left={["SyTUI", { content: "context 90%", priority: 10, minWidth: 11 }]}
            right={[
              { content: "Usage unavailable", priority: 1 },
              { content: "esc", priority: 5 },
            ]}
          />
        </Demo>
      </Split>
      <Split columns={columns}>
        <Demo dense title="ActionBar" description="Content left; ghost, secondary, primary right.">
          <ActionBar
            columns={Math.max(24, Math.floor(columns * 0.65) - 6)}
            start={<Text text="2 unsaved changes" className="fg-muted" />}
            actions={[
              { id: "reset", label: "Reset", variant: "ghost", commandId: "showcase.progress" },
              { id: "cancel", label: "Cancel", commandId: "showcase.toast.open" },
              { id: "save", label: "Save", variant: "primary", commandId: "showcase.form.submit" },
            ]}
          />
        </Demo>
        <Demo dense title="GlyphIcon" description="Vector icon; text on cells.">
          <Line>
            <GlyphIcon name="search" fallback="/" className="fg-accent" />
            <GlyphIcon name="settings" fallback="*" />
            <GlyphIcon name="folder" fallback="#" className="fg-warning" />
            <GlyphIcon name="play" fallback=">" className="fg-success" />
            <GlyphIcon name="check" fallback="v" label="done ✓" className="fg-success" />
          </Line>
        </Demo>
      </Split>
    </Page>
  );
}

/** Overlays live above every page so palette and navbar commands reach them anywhere. */
export function Overlays({ state, controllers }: Omit<PageProps, "columns">): ReactElement {
  return (
    <>
      <Dialog
        id="showcase.sample-dialog"
        label="standalone dialog sample"
        title={<Text text="Dialog" className="fg-heading bold" />}
        open={state.sampleDialogOpen}
        dismissible
        closeCommandId="showcase.sample-dialog.close"
      >
        <Text text="This dialog is independently reachable." />
        <Button label="close dialog sample" commandId="showcase.sample-dialog.close">
          <Text text="Close" />
        </Button>
      </Dialog>
      <Drawer
        id="showcase.sample-drawer"
        label="standalone drawer sample"
        open={state.sampleDrawerOpen}
        closeCommandId="showcase.sample-drawer.close"
      >
        <Text text="This drawer is independently reachable." />
        <Button label="close drawer sample" commandId="showcase.sample-drawer.close">
          <Text text="Close" />
        </Button>
      </Drawer>
      <Popover
        id="showcase.popover"
        label="help popover"
        description="short contextual help"
        open={state.popoverOpen}
        dismissible
        closeCommandId="showcase.popover.close"
      >
        <Text text="popover content" />
      </Popover>
      <ConfirmDialog
        id="showcase.confirm-dialog"
        label="release confirmation"
        title="Publish showcase?"
        message="This is a local demonstration."
        open={state.dialogOpen}
        controller={controllers.dialog}
        confirmLabel="Publish"
        cancelLabel="Cancel"
        confirmCommandId="showcase.confirm"
        cancelCommandId="showcase.cancel"
        closeCommandId="showcase.cancel"
        confirmId="showcase.confirm"
        cancelId="showcase.cancel"
      />
      <Toast
        id="showcase.toast"
        label="showcase toast"
        title="Saved"
        message="the local action completed"
        tone="success"
        open={state.toastOpen}
        closeCommandId="showcase.toast.close"
      />
      <CommandPalette
        id="showcase.palette"
        label="showcase command palette"
        description="local catalogue actions"
        open={state.paletteOpen}
        controller={controllers.palette}
        queryController={controllers.paletteQuery}
        closeCommandId="showcase.palette.close"
        items={PALETTE_ITEMS}
      />
    </>
  );
}
