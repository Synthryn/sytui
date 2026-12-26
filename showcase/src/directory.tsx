import { useState, type ReactElement } from "react";
import {
  Button,
  Cell,
  Column,
  Dialog,
  DialogTrigger,
  Heading,
  Input,
  Label,
  ListBox,
  ListBoxItem,
  Popover,
  Row,
  SearchField,
  Select,
  SelectValue,
  Sheet,
  Table,
  TableBody,
  TableHeader,
  type TableProps,
  useRenderContext,
  Icon,
} from "@synthryn/sytui";
import { pageWidth } from "./app-page.ts";
import { ROLE } from "./page.tsx";

interface Person {
  id: string;
  name: string;
  role: string;
  team: string;
  status: string;
  email: string;
}

const person = (id: string, name: string, role: string, team: string, status: string): Person => ({
  id,
  name,
  role,
  team,
  status,
  email: `${id}@example.com`,
});

const PEOPLE: readonly Person[] = [
  person("ada", "Ada Lovelace", "Engineer", "Core", "Active"),
  person("grace", "Grace Hopper", "Admiral", "Compilers", "Active"),
  person("alan", "Alan Turing", "Researcher", "Core", "Away"),
  person("linus", "Linus Pauling", "Chemist", "Labs", "Active"),
  person("edsger", "Edsger Dijkstra", "Professor", "Labs", "Away"),
  person("barbara", "Barbara Liskov", "Engineer", "Compilers", "Active"),
  person("ken", "Ken Thompson", "Engineer", "Core", "Offline"),
  person("margaret", "Margaret Hamilton", "Lead", "Flight", "Active"),
];

const ALL_TEAMS = "all";
const TEAMS: readonly string[] = [ALL_TEAMS, ...new Set(PEOPLE.map((entry) => entry.team))];

type SortDescriptor = NonNullable<TableProps["sortDescriptor"]>;

const COLUMNS = ["name", "role", "team", "status"] as const;
const HEADINGS = { name: "Name", role: "Role", team: "Team", status: "Status" } as const;
/** Columns of page width each table column needs; the details Sheet still shows hidden fields. */
const COLUMN_FITS = { name: 0, status: 28, role: 40, team: 54 } as const;

const header = (name: (typeof COLUMNS)[number], width: number): ReactElement | null =>
  width < COLUMN_FITS[name] ? null : (
    <Column
      id={name}
      aria-label={HEADINGS[name]}
      isRowHeader={name === "name"}
      allowsSorting
      width={name === "name" ? 20 : "1fr"}
    >
      {({ sortDirection }) => (
        <div className="flex flex-row items-center gap-1">
          <span>{HEADINGS[name]}</span>
          {sortDirection === undefined ? null : (
            <Icon name={sortDirection === "ascending" ? "chevron-up" : "chevron-down"} />
          )}
        </div>
      )}
    </Column>
  );

const cell = (entry: Person, name: (typeof COLUMNS)[number], width: number): ReactElement | null =>
  width < COLUMN_FITS[name] ? null : <Cell>{entry[name]}</Cell>;

function TeamFilter(props: { team: string; setTeam: (team: string) => void }): ReactElement {
  return (
    <Select
      aria-label="Team"
      selectedKey={props.team}
      onSelectionChange={(key) => {
        const next = TEAMS.find((team) => team === key);
        if (next !== undefined) props.setTeam(next);
      }}
      className="flex flex-col"
    >
      <Button variant="secondary">
        <SelectValue />
        <Icon name="chevron-down" />
      </Button>
      <Popover>
        <ListBox aria-label="Teams">
          {TEAMS.map((team) => (
            <ListBoxItem key={team} id={team} textValue={team === ALL_TEAMS ? "All teams" : team}>
              {team === ALL_TEAMS ? "All teams" : team}
            </ListBoxItem>
          ))}
        </ListBox>
      </Popover>
    </Select>
  );
}

/** A searchable, filterable, sortable, selectable table whose rows open a detail Sheet. */
export function PeopleTable(): ReactElement {
  const [query, setQuery] = useState("");
  const [team, setTeam] = useState(ALL_TEAMS);
  const [sort, setSort] = useState<SortDescriptor>({ column: "name", direction: "ascending" });
  const [picked, setPicked] = useState<readonly string[]>([]);
  const [open, setOpen] = useState(false);
  const [activeId, setActiveId] = useState("ada");
  const width = pageWidth(useRenderContext().viewport.columns);
  const needle = query.trim().toLowerCase();
  const column = COLUMNS.find((name) => name === sort.column) ?? "name";
  const rows = PEOPLE.filter(
    (entry) =>
      (team === ALL_TEAMS || entry.team === team) &&
      `${entry.name} ${entry.role} ${entry.team} ${entry.status}`.toLowerCase().includes(needle),
  ).toSorted(
    (a, b) => a[column].localeCompare(b[column]) * (sort.direction === "ascending" ? 1 : -1),
  );
  // Only a row on screen counts as selected: a filter must not leave a hidden row to act on.
  const selected = picked.filter((id) => rows.some((entry) => entry.id === id));
  const active = PEOPLE.find((entry) => entry.id === activeId) ?? PEOPLE[0];
  return (
    <div className="flex flex-col gap-1">
      <div className="flex flex-row flex-wrap items-center gap-x-2 gap-y-1">
        <SearchField
          aria-label="Search people"
          value={query}
          onChange={setQuery}
          className="flex flex-col flex-1 min-w-[24ch] max-w-[48ch]"
        >
          <div className="flex flex-row items-center gap-2">
            <Label className="translate-y-0">Search</Label>
            <Input placeholder="name, role, team or status" style={{ flexGrow: 1 }} />
          </div>
        </SearchField>
        <TeamFilter team={team} setTeam={setTeam} />
      </div>
      <Table
        aria-label="People"
        selectionMode="multiple"
        sortDescriptor={sort}
        onSortChange={setSort}
        dependencies={[rows.map((entry) => entry.id).join(","), String(width)]}
        selectedKeys={picked}
        onSelectionChange={(keys) =>
          setPicked(
            keys === "all"
              ? rows.map((entry) => entry.id)
              : [
                  ...picked.filter((id) => !rows.some((entry) => entry.id === id)),
                  ...[...keys].map(String).filter((id) => rows.some((entry) => entry.id === id)),
                ],
          )
        }
        onRowAction={(key) => {
          setActiveId(String(key));
          setOpen(true);
        }}
      >
        <TableHeader>
          {header("name", width)}
          {header("role", width)}
          {header("team", width)}
          {header("status", width)}
        </TableHeader>
        <TableBody
          renderEmptyState={() => (
            <span className="text-muted-foreground px-2">
              No people match. Clear the search or choose another team.
            </span>
          )}
        >
          {rows.map((entry) => (
            <Row key={entry.id} id={entry.id}>
              <Cell>{entry.name}</Cell>
              {cell(entry, "role", width)}
              {cell(entry, "team", width)}
              {cell(entry, "status", width)}
            </Row>
          ))}
        </TableBody>
      </Table>
      <div className="flex flex-row gap-2 items-center">
        <span {...ROLE.status} className="whitespace-normal text-muted-foreground">
          {`${String(rows.length)} of ${String(PEOPLE.length)} shown, ${String(selected.length)} selected`}
        </span>
        <Button
          variant="secondary"
          isDisabled={selected.length === 0}
          onPress={() => {
            setActiveId(selected[0] ?? activeId);
            setOpen(true);
          }}
        >
          Details
        </Button>
        <DialogTrigger isOpen={open} onOpenChange={setOpen}>
          <Sheet side="right" isDismissable>
            <Dialog aria-label="Person details">
              <Heading slot="title" level={2} className="font-bold text-ring">
                {active?.name ?? ""}
              </Heading>
              <span className="text-foreground">{`Role: ${active?.role ?? ""}`}</span>
              <span className="text-foreground">{`Team: ${active?.team ?? ""}`}</span>
              <span className="text-foreground">{`Status: ${active?.status ?? ""}`}</span>
              <span className="text-foreground">{`Email: ${active?.email ?? ""}`}</span>
              <div className="flex flex-row justify-end gap-[16px]">
                <Button slot="close" variant="primary">
                  Close
                </Button>
              </div>
            </Dialog>
          </Sheet>
        </DialogTrigger>
      </div>
    </div>
  );
}
