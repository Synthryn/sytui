import { useState, type ReactElement, type ReactNode } from "react";
import {
  Button,
  Calendar,
  CalendarCell,
  CalendarGrid,
  CalendarGridBody,
  CalendarGridHeader,
  CalendarHeaderCell,
  Chart,
  Checkbox,
  Group,
  Heading,
  Icon,
  Input,
  Label,
  Link,
  ListBox,
  ListBoxItem,
  Popover,
  ProgressBar,
  Radio,
  RadioGroup,
  SearchField,
  Select,
  SelectValue,
  Slider,
  SliderOutput,
  SliderThumb,
  SliderTrack,
  Switch,
  Tag,
  TagGroup,
  TagList,
  TextField,
  ToggleButton,
  ToggleButtonGroup,
} from "@synthryn/sytui";
import { CalendarDate } from "@internationalized/date";
import type { AppPage, AppPageProps } from "./app-page.ts";
import { CopyButton, KeyCap, Panel, Pill, useLook } from "./chrome.tsx";
import { COMPONENT_DOCS, GROUP_ORDER } from "./docs/docs-registry.ts";
import { APP_PAGES } from "./pages.tsx";
import { Section } from "./page.tsx";

const INSTALL = "npm i @synthryn/sytui react";
/** The narrowest card: its content is as wide as a labelled field needs. */
const CARD_FROM = 36;
const GAP = 2;

const ch = (cells: number): { width: string } => ({ width: `${String(cells)}ch` });

/** Quiet text that is one step smaller where text sizes exist. */
function Fine({
  children,
  className = "",
}: {
  children: string;
  className?: string;
}): ReactElement {
  const { pixels } = useLook();
  return (
    <span
      className={`whitespace-normal text-muted-foreground ${pixels ? "text-sm" : ""} ${className}`}
    >
      {children}
    </span>
  );
}

function Tile(props: {
  title?: string;
  hint?: string;
  aside?: ReactNode;
  className?: string;
  children: ReactNode;
}): ReactElement {
  return (
    <Panel className={props.className ?? "gap-4 px-4 py-4"}>
      {props.title === undefined ? null : (
        <div className="flex flex-col">
          <div className="flex flex-row items-center justify-between">
            <Heading level={2} className="text-base font-semibold">
              {props.title}
            </Heading>
            {props.aside}
          </div>
          {props.hint === undefined ? null : <Fine>{props.hint}</Fine>}
        </div>
      )}
      {props.children}
    </Panel>
  );
}

function Account(): ReactElement {
  return (
    <Tile title="Create an account" hint="It takes less than a minute.">
      <TextField defaultValue="Ada Moreno">
        <Label>Name</Label>
        <Input />
      </TextField>
      <TextField>
        <Label>Email</Label>
        <Input placeholder="you@example.com" />
      </TextField>
      <Checkbox defaultSelected>Send me product news</Checkbox>
      <Button className="w-full">Create account</Button>
      <Button variant="secondary" className="w-full">
        Use a passkey
      </Button>
    </Tile>
  );
}

const SYMBOLS = ["plus", "copy", "folder", "settings", "trash"] as const;

function Buttons(): ReactElement {
  const { pixels } = useLook();
  return (
    <Tile title="Buttons" hint="Three of the variants, and square ones for icons.">
      <div className="flex flex-row gap-1">
        <Button>Save</Button>
        <Button variant="secondary">Cancel</Button>
        <Button variant="destructive">Delete</Button>
      </div>
      <div className="flex flex-row gap-1">
        {SYMBOLS.slice(0, pixels ? 5 : 4).map((name) => (
          <Button key={name} size="icon" variant="secondary" aria-label={name}>
            <Icon name={name} />
          </Button>
        ))}
      </div>
    </Tile>
  );
}

/** Requests in every second hour; every third sample is named under the plot. */
const HOURS = [410, 300, 620, 1480, 3350, 5300, 6240, 5810, 7100, 8200, 5400, 4000].map(
  (value, at) => ({
    value,
    ...(at % 3 === 0
      ? { id: `h${String(at)}`, label: `${String(at * 2).padStart(2, "0")}:00` }
      : {}),
  }),
);

function Requests(): ReactElement {
  const { width } = useTile();
  const { pixels } = useLook();
  return (
    <Tile>
      <div className="flex flex-col">
        <Fine>Requests today</Fine>
        <div className="flex flex-row items-center justify-between">
          <span className={`font-bold ${pixels ? "text-2xl" : ""}`}>48,210</span>
          <Pill tone="good">+12.4%</Pill>
        </div>
      </div>
      <Chart
        label="Requests today"
        width={width}
        height={7}
        series={[{ id: "requests", label: "Requests", kind: "area", points: HOURS }]}
      />
    </Tile>
  );
}

const PEOPLE = [
  { name: "Ines Falk", email: "ines@example.com", role: "Owner", tint: "bg-indigo-500/20" },
  { name: "Tomas Reyes", email: "tomas@example.com", role: "Editor", tint: "bg-emerald-500/20" },
  { name: "Mara Lind", email: "mara@example.com", role: "Viewer", tint: "bg-amber-500/20" },
] as const;

function Initials({ name, tint }: { name: string; tint: string }): ReactElement {
  const { pixels } = useLook();
  const letters = name
    .split(" ")
    .map((word) => word[0] ?? "")
    .join("");
  return (
    <div
      className={`flex flex-row items-center justify-center shrink-0 w-[4ch] ${pixels ? "h-8 rounded-full" : "h-4"} ${tint}`}
      aria-hidden
    >
      <span className={`w-full text-center ${pixels ? "text-xs font-medium" : ""}`}>{letters}</span>
    </div>
  );
}

function Team(): ReactElement {
  return (
    <Tile title="Team" hint="Who can open this project.">
      {PEOPLE.map((person) => (
        <div key={person.name} className="flex flex-row items-center gap-1">
          <Initials name={person.name} tint={person.tint} />
          <div className="flex flex-col flex-1 min-w-0 overflow-hidden">
            <span>{person.name}</span>
            <Fine className="whitespace-nowrap">{person.email}</Fine>
          </div>
          <Pill tone="neutral">{person.role}</Pill>
        </div>
      ))}
      <Button variant="secondary" className="w-full">
        Invite people
      </Button>
    </Tile>
  );
}

/** A label at the left, its control at the right edge; the whole row is the press target. */
const SETTING =
  "flex flex-row-reverse justify-between text-foreground data-[focus-visible]:underline";

function Notifications(): ReactElement {
  return (
    <Tile title="Notifications">
      <Switch defaultSelected className={SETTING}>
        Mentions
      </Switch>
      <Switch defaultSelected className={SETTING}>
        Direct messages
      </Switch>
      <Switch className={SETTING}>Weekly summary</Switch>
    </Tile>
  );
}

function Month(): ReactElement {
  const { pixels } = useLook();
  return (
    <Panel className="flex-row justify-center px-1 py-4">
      <Calendar
        aria-label="Appointment"
        defaultValue={new CalendarDate(2026, 6, 10)}
        className="flex flex-col w-fit"
      >
        <div className="flex flex-row items-center">
          <Button slot="previous">
            <Icon name="chevron-left" />
          </Button>
          <div className="flex flex-row flex-1 justify-center">
            <Heading className="text-base font-semibold" />
          </div>
          <Button slot="next">
            <Icon name="chevron-right" />
          </Button>
        </div>
        <CalendarGrid>
          <CalendarGridHeader>
            {(day: string) => <CalendarHeaderCell>{day}</CalendarHeaderCell>}
          </CalendarGridHeader>
          <CalendarGridBody>
            {(date: CalendarDate) => (
              <CalendarCell date={date} className={pixels ? "h-8 rounded-md" : ""} />
            )}
          </CalendarGridBody>
        </CalendarGrid>
      </Calendar>
    </Panel>
  );
}

const PLANS = [
  { id: "starter", name: "Starter", price: "Free" },
  { id: "team", name: "Team", price: "12 a month" },
  { id: "business", name: "Business", price: "40 a month" },
] as const;

function Plan(): ReactElement {
  return (
    <Tile title="Plan" hint="Change it at any time." aside={<Pill tone="brand">Team</Pill>}>
      <RadioGroup aria-label="Plan" defaultValue="team" className="flex flex-col gap-4 w-full">
        {PLANS.map((plan) => (
          <div key={plan.id} className="flex flex-row items-center justify-between w-full">
            <Radio value={plan.id}>{plan.name}</Radio>
            <Fine className="text-end">{plan.price}</Fine>
          </div>
        ))}
      </RadioGroup>
    </Tile>
  );
}

function Filters(): ReactElement {
  const [tags, setTags] = useState(["Open", "Bug", "Urgent", "Web"]);
  return (
    <Tile title="Filters">
      <SearchField aria-label="Filter issues">
        <Group>
          <Icon name="search" className="text-muted-foreground" />
          <Input placeholder="Search issues" />
        </Group>
      </SearchField>
      <TagGroup
        aria-label="Active filters"
        selectionMode="multiple"
        defaultSelectedKeys={["Open"]}
        onRemove={(keys) => setTags(tags.filter((tag) => !keys.has(tag)))}
      >
        <Group size="small" className="flex flex-col">
          <TagList>
            {tags.map((tag) => (
              <Tag key={tag} id={tag}>
                {tag}
              </Tag>
            ))}
          </TagList>
        </Group>
      </TagGroup>
    </Tile>
  );
}

function Display(): ReactElement {
  const [density, setDensity] = useState(new Set(["default"]));
  return (
    <Tile title="Display">
      {(["Brightness", "Contrast"] as const).map((name, at) => (
        <Slider
          key={name}
          defaultValue={at === 0 ? 70 : 45}
          minValue={0}
          maxValue={100}
          className="flex flex-col w-full"
        >
          <div className="flex flex-row justify-between">
            <Label>{name}</Label>
            <SliderOutput className="text-muted-foreground" />
          </div>
          <SliderTrack>
            <SliderThumb />
          </SliderTrack>
        </Slider>
      ))}
      <ToggleButtonGroup
        aria-label="Density"
        disallowEmptySelection
        selectedKeys={density}
        onSelectionChange={(keys) => setDensity(new Set([...keys].map(String)))}
        className="gap-1"
      >
        <ToggleButton id="compact">Tight</ToggleButton>
        <ToggleButton id="default">Default</ToggleButton>
        <ToggleButton id="roomy">Roomy</ToggleButton>
      </ToggleButtonGroup>
    </Tile>
  );
}

const STEPS = [
  { name: "Install packages", done: true },
  { name: "Run tests", done: true },
  { name: "Publish", done: false },
] as const;

function Deployment(): ReactElement {
  const { width } = useTile();
  return (
    <Tile title="Release 2.4" aside={<Pill tone="warn">Running</Pill>}>
      <ProgressBar aria-label="Release 2.4" value={68} barWidth={width - 6} />
      <div className="flex flex-col">
        {STEPS.map((step) => (
          <div key={step.name} className="flex flex-row items-center gap-1">
            <Icon
              name={step.done ? "check" : "play"}
              className={step.done ? "text-success" : "text-muted-foreground"}
            />
            <span className={step.done ? "" : "text-muted-foreground"}>{step.name}</span>
          </div>
        ))}
      </div>
      <Button variant="secondary" className="w-full">
        View log
      </Button>
    </Tile>
  );
}

function Confirm(): ReactElement {
  return (
    <Tile
      title="Delete this project?"
      hint="Its history and files go with it. You cannot undo this."
    >
      <div className="flex flex-row justify-end gap-1">
        <Button variant="secondary">Keep it</Button>
        <Button variant="destructive">Delete</Button>
      </div>
    </Tile>
  );
}

const SHORTCUTS = [
  ["Search", "/"],
  ["New issue", "C"],
  ["Go to inbox", "G I"],
] as const;

function Shortcuts(): ReactElement {
  return (
    <Tile title="Shortcuts">
      <div className="flex flex-col gap-4">
        {SHORTCUTS.map(([does, key]) => (
          <div key={does} className="flex flex-row items-center justify-between">
            <span>{does}</span>
            <KeyCap>{key}</KeyCap>
          </div>
        ))}
      </div>
    </Tile>
  );
}

function Priority(): ReactElement {
  return (
    <Tile title="New issue">
      <TextField defaultValue="Export fails on long names">
        <Label>Title</Label>
        <Input />
      </TextField>
      <Select defaultSelectedKey="high">
        <Label>Priority</Label>
        <Button className="w-full">
          <SelectValue />
          <Icon name="chevron-down" className="text-muted-foreground" />
        </Button>
        <Popover>
          <ListBox aria-label="Priority">
            <ListBoxItem id="low">Low</ListBoxItem>
            <ListBoxItem id="medium">Medium</ListBoxItem>
            <ListBoxItem id="high">High</ListBoxItem>
          </ListBox>
        </Popover>
      </Select>
      <div className="flex flex-row justify-end">
        <Button>Create issue</Button>
      </div>
    </Tile>
  );
}

/** Columns inside one tile, for the parts that take their width as a number. */
function useTile(): { width: number } {
  const { width } = useLook();
  const columns = columnsFor(width);
  return { width: cardWidth(width, columns) - 4 };
}

const columnsFor = (width: number): number =>
  Math.max(1, Math.min(4, Math.floor((width + GAP) / (CARD_FROM + GAP))));
const cardWidth = (width: number, columns: number): number =>
  Math.floor((width - GAP * (columns - 1)) / columns);

/** The tiles in reading order for one, two, three and four columns of about equal height. */
const BOARD: readonly (readonly (readonly (() => ReactElement)[])[])[] = [
  [
    [
      Account,
      Requests,
      Buttons,
      Team,
      Month,
      Notifications,
      Plan,
      Filters,
      Display,
      Deployment,
      Priority,
      Confirm,
      Shortcuts,
    ],
  ],
  [
    [Account, Team, Display, Notifications, Confirm, Shortcuts],
    [Requests, Month, Buttons, Plan, Filters, Deployment, Priority],
  ],
  [
    [Account, Buttons, Notifications, Priority],
    [Requests, Team, Display, Confirm],
    [Month, Plan, Filters, Deployment, Shortcuts],
  ],
  [
    [Account, Buttons, Shortcuts],
    [Requests, Team, Notifications],
    [Month, Filters, Deployment],
    [Plan, Display, Priority],
  ],
];

function Board(): ReactElement {
  const { width } = useLook();
  const count = columnsFor(width);
  const columns = BOARD[count - 1] ?? [];
  return (
    <div className="flex flex-row gap-[2ch]" aria-label="Live components">
      {columns.map((tiles, at) => (
        <div key={at} className="flex flex-col gap-4 shrink-0" style={ch(cardWidth(width, count))}>
          {tiles.map((TileView) => (
            <TileView key={TileView.name} />
          ))}
        </div>
      ))}
    </div>
  );
}

function Hero(props: AppPageProps): ReactElement {
  const { pixels, width } = useLook();
  const wide = width >= 110;
  // The command and a worded button do not fit side by side in the narrowest windows.
  const narrow = width < 48;
  return (
    <div
      className={`flex ${wide ? "flex-row items-center justify-between" : "flex-col gap-4"} gap-x-4`}
    >
      <div className="flex flex-col">
        <Heading level={1} className={pixels ? "text-3xl font-bold" : "font-bold"}>
          Components for terminal apps
        </Heading>
        <span className="whitespace-normal text-muted-foreground">
          {`${String(COMPONENT_DOCS.length)} React components with one look, for the keyboard and the mouse.`}
        </span>
      </div>
      <div className="flex flex-row flex-wrap items-center gap-x-[2ch] gap-y-4">
        <div
          className={`flex flex-row items-center ${narrow ? "gap-[1ch]" : "gap-[2ch]"} pl-2 pr-1 ${pixels ? "h-8 rounded-md inset-ring-1 inset-ring-border/40" : "bg-card"}`}
        >
          <span className="font-mono whitespace-pre text-foreground">{INSTALL}</span>
          <CopyButton
            text={INSTALL}
            label="Copy install command"
            clipboard={props.clipboard}
            compact={narrow}
          />
        </div>
        <Button
          size={pixels ? "default" : "small"}
          onPress={() => props.open(COMPONENT_DOCS[0]?.slug ?? "")}
        >
          Browse components
        </Button>
      </div>
    </div>
  );
}

/** Every component by group, so the first page also answers "is there one for this?". */
function Index(props: AppPageProps): ReactElement {
  const { width, pixels } = useLook();
  const columns = Math.max(1, Math.min(6, Math.floor(width / 24)));
  const lists = [
    ...GROUP_ORDER.map((group) => ({
      group,
      entries: COMPONENT_DOCS.filter((doc) => doc.group === group),
    })),
    { group: "Blocks", entries: APP_PAGES.filter((page) => page.group === "Workflows") },
    { group: "Tools", entries: APP_PAGES.filter((page) => page.group === "Tools") },
  ].filter(({ entries }) => entries.length > 0);
  // The shortest column takes the next group, so the columns end near each other.
  const stacks = Array.from({ length: columns }, () => ({ rows: 0, lists: [] as typeof lists }));
  for (const list of lists) {
    const shortest = stacks.reduce((least, stack) => (stack.rows < least.rows ? stack : least));
    shortest.lists.push(list);
    shortest.rows += list.entries.length + 2;
  }
  return (
    <Section title="All components" note={`${String(COMPONENT_DOCS.length)} with their parts`}>
      <Panel className="px-4 py-4">
        <div className="flex flex-row">
          {stacks.map((stack, at) => (
            <div key={at} className="flex flex-col flex-1 min-w-0 gap-4">
              {stack.lists.map(({ group, entries }) => (
                <div key={group} className="flex flex-col">
                  <span
                    className={
                      pixels ? "text-xs text-muted-foreground" : "font-bold text-foreground"
                    }
                  >
                    {group}
                  </span>
                  {entries.map((entry) => (
                    <Link
                      key={entry.slug}
                      aria-label={`Open ${entry.name}`}
                      onPress={() => props.open(entry.slug)}
                      className={({ isHovered, isFocusVisible }) =>
                        `w-fit ${isFocusVisible ? "bg-ring text-ring-foreground" : isHovered ? "text-foreground underline" : pixels ? "text-foreground" : "text-muted-foreground"}`
                      }
                    >
                      {entry.name}
                    </Link>
                  ))}
                </div>
              ))}
            </div>
          ))}
        </div>
      </Panel>
    </Section>
  );
}

function Start(props: AppPageProps): ReactElement {
  return (
    <div className="flex flex-col gap-4">
      <Hero {...props} />
      <Board />
      <Index {...props} />
    </div>
  );
}

export const START_PAGE: AppPage = {
  name: "Overview",
  slug: "start",
  group: "Start",
  description: "SyTUI is a React component library for terminal applications.",
  Page: Start,
};
