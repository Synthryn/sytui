/** @jsxImportSource @synthryn/sytui */
import { useState, useSyncExternalStore, type ReactElement } from "react";
import {
  Button,
  Cell,
  Column,
  ListBox,
  ListBoxItem,
  Row,
  Table,
  TableBody,
  TableHeader,
  cx,
} from "@synthryn/sytui";
import { render } from "@synthryn/sytui/testing";

export type LegacyState = { branch: string; dirty: boolean };

export function renderLegacyStatus(state: LegacyState): string {
  return `${state.dirty ? "* " : "  "}${state.branch}`;
}

export function saveLegacyState(state: LegacyState): LegacyState {
  return { ...state, dirty: false };
}

interface State {
  readonly branch: string;
  readonly dirty: boolean;
}

let state: State = { branch: "main", dirty: true };
const listeners = new Set<() => void>();

const store = {
  getSnapshot: () => state,
  subscribe: (listener: () => void) => {
    listeners.add(listener);
    return () => void listeners.delete(listener);
  },
};

export function Repository(): ReactElement {
  const current = useSyncExternalStore(store.subscribe, store.getSnapshot);
  return (
    <div aria-label="repository" className="flex-col">
      <span>{`${current.dirty ? "* " : "  "}${current.branch}`}</span>
      <Button onPress={saveRepository}>Save</Button>
    </div>
  );
}

function saveRepository(): void {
  state = { ...state, dirty: false };
  for (const listener of listeners) listener();
}

interface Session {
  readonly id: string;
  readonly label: string;
  readonly disabled?: boolean;
}

const sessions: readonly Session[] = [
  { id: "one", label: "one" },
  { id: "two", label: "two" },
  { id: "locked", label: "locked", disabled: true },
];

const openedSessionIds: string[] = [];

type SessionActivation =
  | { readonly ok: true; readonly id: string }
  | { readonly ok: false; readonly error: string };

function activateSession(id: string): SessionActivation {
  const session = sessions.find((candidate) => candidate.id === id);
  if (session === undefined) return { ok: false, error: `session ${id} is missing` };
  if (session.disabled === true) return { ok: false, error: `session ${id} is disabled` };
  openedSessionIds.push(session.id);
  return { ok: true, id: session.id };
}

export function SessionList(): ReactElement {
  return (
    <ListBox
      aria-label="sessions"
      disabledKeys={sessions.flatMap((session) => (session.disabled === true ? [session.id] : []))}
      onAction={(key) => {
        const activated = activateSession(String(key));
        if (!activated.ok) throw new Error(activated.error);
      }}
    >
      {sessions.map((session) => (
        <ListBoxItem key={session.id} id={session.id}>
          {session.label}
        </ListBoxItem>
      ))}
    </ListBox>
  );
}

const processes = [
  { id: "worker", name: "worker", cpu: "12%" },
  { id: "editor", name: "editor", cpu: "4%" },
];

export function Output(): ReactElement {
  const [direction, setDirection] = useState<"ascending" | "descending">("descending");
  return (
    <div aria-label="output" className={cx("flex-col gap-1", "overflow-y-auto")}>
      <div aria-label="result" className="flex-col">
        <span className="font-bold">Result</span>
        <span>The answer is arriving one chunk at a time.</span>
      </div>
      <div aria-label="activity" className="flex-col">
        <span>running tests</span>
      </div>
      <Table
        aria-label="processes"
        sortDescriptor={{ column: "cpu", direction }}
        onSortChange={(descriptor) => setDirection(descriptor.direction)}
      >
        <TableHeader>
          <Column id="name" isRowHeader allowsSorting width={20}>
            name
          </Column>
          <Column id="cpu" allowsSorting width={8}>
            cpu
          </Column>
        </TableHeader>
        <TableBody>
          {processes.map((process) => (
            <Row key={process.id} id={process.id}>
              <Cell>{process.name}</Cell>
              <Cell>{process.cpu}</Cell>
            </Row>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

export const changes = (
  <div
    aria-label="changes"
    className={cx(
      "flex-col gap-1",
      "p-1 bg-muted",
      "border border-border",
      "focus-within:border-primary",
    )}
  >
    <span className="text-muted-foreground">unstaged files</span>
    <span className="text-success font-bold">3 added</span>
    <span className="text-destructive">1 deleted</span>
  </div>
);

export async function testSessionList(): Promise<void> {
  const view = await render(<SessionList />, { columns: 20, rows: 8 });
  try {
    const sessionsView = view.getByRole("listbox", { name: "sessions" });
    await view.user.keyboard("{Tab}{ArrowDown}{Enter}");
    if (!openedSessionIds.includes("two")) throw new Error("the selected session did not open");
    await view.user.press(view.getByRole("option", { name: "two" }));
    if (openedSessionIds.length !== 2) throw new Error("pointer did not open the session");
    if (sessionsView.role !== "listbox") throw new Error("session list role was not preserved");
    const disabledSession = sessions.find((session) => session.disabled === true);
    if (disabledSession === undefined) throw new Error("disabled session fixture is missing");
    const disabledView = view.getByRole("option", { name: disabledSession.label, disabled: true });
    const blocked = activateSession(disabledSession.id);
    if (blocked.ok || blocked.error !== `session ${disabledSession.id} is disabled`) {
      throw new Error("disabled session action was not rejected with its domain ID");
    }
    const before = openedSessionIds.length;
    await view.user.press(disabledView);
    if (openedSessionIds.length !== before) throw new Error("disabled pointer action was handled");
  } finally {
    await view.unmount();
  }
}
