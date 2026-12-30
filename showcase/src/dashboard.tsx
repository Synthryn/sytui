import { useState, type ReactElement } from "react";
import {
  Button,
  Cell,
  Chart,
  Column,
  Group,
  Heading,
  Icon,
  Input,
  ListBox,
  ListBoxItem,
  Meter,
  Popover,
  Row,
  SearchField,
  Select,
  SelectValue,
  Table,
  TableBody,
  TableHeader,
  ThemeProvider,
  Toolbar,
  usePixelLayout,
  type ChartPointInput,
  type IconProps,
} from "@synthryn/sytui";
import { Hairline, NavLink, Panel, Pill, ROLE, Segments, useLook, type Tone } from "./chrome.tsx";

const RANGES = [
  { id: "day", label: "24 hours" },
  { id: "week", label: "7 days" },
  { id: "month", label: "30 days" },
] as const;
type Range = (typeof RANGES)[number]["id"];

interface Period {
  readonly stats: readonly (readonly [
    name: string,
    value: string,
    change: string,
    better: boolean,
  ])[];
  readonly labels: readonly string[];
  readonly now: readonly number[];
  readonly before: readonly number[];
}

const PERIODS: Readonly<Record<Range, Period>> = {
  day: {
    stats: [
      ["Requests", "48,210", "+12.4%", true],
      ["Median response", "184 ms", "−9 ms", true],
      ["Failed", "0.31%", "+0.05", false],
      ["Active users", "2,904", "+3.1%", true],
    ],
    labels: ["00:00", "", "", "06:00", "", "", "12:00", "", "", "18:00", "", ""],
    now: [410, 300, 620, 1480, 3350, 5300, 6240, 5810, 7100, 8200, 5400, 4000],
    before: [380, 290, 540, 1300, 2900, 4700, 5600, 5900, 6100, 7000, 4700, 3480],
  },
  week: {
    stats: [
      ["Requests", "312,480", "+6.8%", true],
      ["Median response", "191 ms", "−4 ms", true],
      ["Failed", "0.28%", "−0.02", true],
      ["Active users", "9,117", "+1.9%", true],
    ],
    labels: ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"],
    now: [44100, 47800, 46900, 51200, 53400, 36800, 32280],
    before: [41200, 45100, 45800, 46700, 48900, 34700, 30180],
  },
  month: {
    stats: [
      ["Requests", "1.31 M", "+18.2%", true],
      ["Median response", "202 ms", "+11 ms", false],
      ["Failed", "0.34%", "−0.06", true],
      ["Active users", "21,840", "+7.5%", true],
    ],
    labels: ["Week 1", "Week 2", "Week 3", "Week 4"],
    now: [298000, 322000, 337000, 353000],
    before: [251000, 274000, 281000, 302000],
  },
};

const REGIONS = [
  ["Frankfurt", 42],
  ["Virginia", 31],
  ["Singapore", 18],
  ["Sao Paulo", 9],
] as const;

type Status = "Live" | "Rolling out" | "Failed" | "Paused";
const TONE: Readonly<Record<Status, Tone>> = {
  Live: "good",
  "Rolling out": "warn",
  Failed: "bad",
  Paused: "neutral",
};

interface Release {
  readonly id: string;
  readonly service: string;
  readonly version: string;
  readonly status: Status;
  readonly owner: string;
  readonly when: string;
}

const release = (
  service: string,
  version: string,
  status: Status,
  owner: string,
  when: string,
): Release => ({ id: `${service}-${version}`, service, version, status, owner, when });

const RELEASES: readonly Release[] = [
  release("checkout-api", "2.4.0", "Rolling out", "Ines Falk", "4 min ago"),
  release("search-index", "1.18.2", "Live", "Tomas Reyes", "52 min ago"),
  release("mail-worker", "0.9.7", "Failed", "Mara Lind", "2 h ago"),
  release("image-resizer", "3.1.1", "Live", "Ines Falk", "5 h ago"),
  release("auth-gateway", "5.0.3", "Live", "Jonas Berg", "Yesterday"),
  release("billing-sync", "1.2.0", "Paused", "Mara Lind", "Yesterday"),
];

const ANY = "any";
const STATUSES: readonly string[] = [ANY, "Live", "Rolling out", "Failed", "Paused"];

const PLACES: readonly (readonly [name: string, icon: IconProps["name"], count: string])[] = [
  ["Overview", "star", ""],
  ["Releases", "play", "6"],
  ["Services", "folder", "14"],
  ["Alerts", "warning", "2"],
  ["People", "user", ""],
  ["Settings", "settings", ""],
];

function Nav(props: { place: string; go: (place: string) => void }): ReactElement {
  const { pixels } = useLook();
  return (
    <div className="relative flex flex-col shrink-0 w-[26ch] gap-4 px-2 py-4">
      <Hairline edge="right" />
      <div className="flex flex-row items-center gap-1 px-2">
        <div
          className={`flex flex-row items-center justify-center w-[4ch] ${pixels ? "h-8 rounded-md" : "h-4"} bg-emerald-600`}
        >
          <span className="w-full text-center font-bold text-white">N</span>
        </div>
        <div className="flex flex-col">
          <span className="font-semibold">Northwind</span>
          {pixels ? <span className="text-xs text-muted-foreground">Production</span> : null}
        </div>
      </div>
      <Toolbar orientation="vertical" aria-label="Northwind" className="gap-0">
        {PLACES.map(([name, icon, count]) => (
          <NavLink
            key={name}
            name={name}
            label={
              <>
                <Icon name={icon} />
                <span className={`flex-1 ${pixels ? "text-sm" : ""}`}>{name}</span>
                <span
                  className={`w-[3ch] text-right ${pixels ? "text-xs text-muted-foreground" : ""}`}
                >
                  {count}
                </span>
              </>
            }
            isCurrent={name === props.place}
            onPress={() => props.go(name)}
            className={pixels ? "h-8 gap-1 px-2 rounded-md" : "gap-1 px-2"}
          />
        ))}
      </Toolbar>
    </div>
  );
}

function Stat(props: { stat: Period["stats"][number]; width: number }): ReactElement {
  const [name, value, change, better] = props.stat;
  const { pixels } = useLook();
  return (
    <Tile width={props.width}>
      <span className={`text-muted-foreground ${pixels ? "text-sm" : ""}`}>{name}</span>
      <div className="flex flex-row items-center justify-between">
        <span className={`font-bold ${pixels ? "text-2xl" : ""}`}>{value}</span>
        <Pill tone={better ? "good" : "bad"}>{change}</Pill>
      </div>
    </Tile>
  );
}

/** A box inside the screen: a hairline with pixels, a darker fill on cells, where the screen is a fill itself. */
function Tile(props: { width: number; children: ReactElement | ReactElement[] }): ReactElement {
  const { pixels } = useLook();
  return (
    <div
      className={`flex flex-col shrink-0 px-4 py-4 ${pixels ? "rounded-lg inset-ring-1 inset-ring-border/30" : "bg-background"}`}
      style={{ width: `${String(props.width)}ch` }}
    >
      {props.children}
    </div>
  );
}

function Traffic({ period, width }: { period: Period; width: number }): ReactElement {
  // A sample without a name of its own shows none under the plot.
  const points = (values: readonly number[]): readonly ChartPointInput[] =>
    values.map((value, at) => {
      const label = period.labels[at] ?? "";
      return label === "" ? { value } : { id: label, label, value };
    });
  return (
    <Tile width={width}>
      <Heading level={3} className="text-base font-semibold">
        Requests
      </Heading>
      <Chart
        label="Requests against the period before"
        width={width - 4}
        height={12}
        showLegend
        series={[
          { id: "now", label: "This period", kind: "area", points: points(period.now) },
          { id: "before", label: "Period before", kind: "line", points: points(period.before) },
        ]}
      />
    </Tile>
  );
}

function Regions({ width }: { width: number }): ReactElement {
  return (
    <Tile width={width}>
      <Heading level={3} className="text-base font-semibold">
        Regions
      </Heading>
      <div className="flex flex-col gap-4 pt-4">
        {REGIONS.map(([name, share]) => (
          <div key={name} className="flex flex-col">
            <span className="text-muted-foreground">{name}</span>
            <Meter aria-label={name} value={share} barWidth={width - 10} locale="en-US" />
          </div>
        ))}
      </div>
    </Tile>
  );
}

/** Columns of the table and the width from which each has room. */
const COLUMNS = [
  { id: "service", name: "Service", from: 0 },
  { id: "version", name: "Version", from: 60 },
  { id: "status", name: "Status", from: 0 },
  { id: "owner", name: "Owner", from: 76 },
  { id: "when", name: "Started", from: 48 },
] as const;

function Releases({ width }: { width: number }): ReactElement {
  const { pixels } = useLook();
  const pixelLayout = usePixelLayout();
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState(ANY);
  const rows = RELEASES.filter(
    (entry) =>
      (status === ANY || entry.status === status) &&
      `${entry.service} ${entry.owner}`.toLowerCase().includes(query.trim().toLowerCase()),
  );
  const columns = COLUMNS.filter((column) => width >= column.from);
  const small = pixels ? "text-sm" : "";
  const size = pixels ? "default" : "small";
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-row items-center gap-[2ch]">
        <Heading level={3} className="text-base font-semibold">
          Releases
        </Heading>
        <div className="flex-1" />
        <SearchField
          aria-label="Find a release"
          value={query}
          onChange={setQuery}
          className="w-[26ch]"
        >
          <Group size={size} className={pixels ? "px-2 inset-ring-border/40" : ""}>
            <Icon name="search" className="text-muted-foreground" />
            <Input placeholder="Service or owner" className={small} />
          </Group>
        </SearchField>
        {width < 64 ? null : (
          <Select
            aria-label="Status"
            size={size}
            selectedKey={status}
            onSelectionChange={(key) => setStatus(String(key))}
          >
            <Button className={`w-[18ch] ${pixels ? "px-3 inset-ring-border/40 text-sm" : ""}`}>
              <SelectValue />
              <Icon name="chevron-down" className="text-muted-foreground" />
            </Button>
            <Popover>
              <ListBox aria-label="Status">
                {STATUSES.map((name) => (
                  <ListBoxItem key={name} id={name} textValue={name === ANY ? "Any status" : name}>
                    {name === ANY ? "Any status" : name}
                  </ListBoxItem>
                ))}
              </ListBox>
            </Popover>
          </Select>
        )}
      </div>
      {/* The table head takes no class, so its fill and line come from the theme. */}
      <ThemeProvider theme={{ "--color-background": "transparent", "--color-border": "#80808a4d" }}>
        <Table
          aria-label="Releases"
          dependencies={[rows.map((entry) => entry.id).join(), width, pixels, pixelLayout]}
          className={pixels ? "border-0 rounded-lg inset-ring-1 inset-ring-border" : "border-0"}
        >
          <TableHeader>
            {columns.map((column) => (
              <Column key={column.id} id={column.id} isRowHeader={column.id === "service"}>
                <span
                  className={pixels ? `text-xs ${pixelLayout ? "" : "translate-y-[0.5lh]"}` : ""}
                >
                  {column.name}
                </span>
              </Column>
            ))}
          </TableHeader>
          <TableBody
            renderEmptyState={() => (
              <span className="px-2 text-muted-foreground">No release matches.</span>
            )}
          >
            {rows.map((entry) => (
              <Row
                key={entry.id}
                id={entry.id}
                className={`border-0 ${pixels ? "min-h-8" : "min-h-4"}`}
              >
                {columns.map((column) => (
                  <Cell key={column.id} textValue={entry[column.id]}>
                    {column.id === "status" ? (
                      <Pill tone={TONE[entry.status]}>{entry.status}</Pill>
                    ) : (
                      <span
                        className={
                          column.id === "service" ? "font-medium" : `text-muted-foreground ${small}`
                        }
                      >
                        {entry[column.id]}
                      </span>
                    )}
                  </Cell>
                ))}
              </Row>
            ))}
          </TableBody>
        </Table>
      </ThemeProvider>
    </div>
  );
}

const NAV_FROM = 108;
const GAP = 2;

/** A whole app screen from library parts only: navigation, filters, figures, a chart and a table. */
export function Dashboard(): ReactElement {
  const { width, pixels } = useLook();
  const [range, setRange] = useState<Range>("day");
  const [place, setPlace] = useState("Overview");
  const [drafts, setDrafts] = useState(0);
  const period = PERIODS[range];
  const nav = width >= NAV_FROM;
  const inner = width - (nav ? 26 : 0) - 4;
  const across = inner >= 96 ? 4 : inner >= 50 ? 2 : 1;
  // Whole cells: the first tiles take what does not divide, so every row ends at the same column.
  const room = inner - GAP * (across - 1);
  const widths = Array.from(
    { length: across },
    (_, at) => Math.floor(room / across) + (at < room % across ? 1 : 0),
  );
  const side = inner >= 96 ? (widths.at(-1) ?? 0) : 0;
  const rows = Array.from({ length: Math.ceil(period.stats.length / across) }, (_, at) =>
    period.stats.slice(at * across, (at + 1) * across),
  );
  return (
    <Panel className="flex-row overflow-hidden">
      {nav ? <Nav place={place} go={setPlace} /> : null}
      <div className="flex flex-col flex-1 min-w-0 gap-4 px-4 py-4">
        <div className="flex flex-row flex-wrap items-center gap-x-[2ch]">
          <Heading level={2} className={pixels ? "text-2xl font-bold" : "font-bold"}>
            {place}
          </Heading>
          <div className="flex-1" />
          <Segments
            label="Period"
            choices={RANGES}
            value={range}
            onChange={(next) => setRange(RANGES.find(({ id }) => id === next)?.id ?? "day")}
          />
          <Button size={pixels ? "default" : "small"} onPress={() => setDrafts(drafts + 1)}>
            New release
          </Button>
        </div>
        {rows.map((stats, at) => (
          <div key={at} className="flex flex-row gap-[2ch]">
            {stats.map((entry, column) => (
              <Stat key={entry[0]} stat={entry} width={widths[column] ?? 0} />
            ))}
          </div>
        ))}
        <div className="flex flex-row gap-[2ch]">
          <Traffic period={period} width={side === 0 ? inner : inner - side - GAP} />
          {side === 0 ? null : <Regions width={side} />}
        </div>
        {drafts === 0 ? null : (
          <span className="text-muted-foreground" {...ROLE.status}>
            {`${String(drafts)} draft ${drafts === 1 ? "release" : "releases"} saved`}
          </span>
        )}
        <Releases width={inner} />
      </div>
    </Panel>
  );
}
