/** @jsxImportSource sytui */

import {
  createApp,
  createAppSource,
  cx,
  type SytuiApp,
  type UIActionContext,
  type UIElement,
} from "sytui";
import { renderComponent } from "@sytui/testing";
import {
  Button,
  DataGrid,
  List,
  ListController,
  Markdown,
  MarkdownController,
  Panel,
  Text,
  Transcript,
  TranscriptController,
  dispatchControllerAction,
} from "sytui/ui";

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

const source = createAppSource<State>({
  initialState: { branch: "main", dirty: true },
  render: (state) => (
    <Panel label="repository">
      <Text>
        {state.dirty ? "* " : "  "}
        {state.branch}
      </Text>
      <Button commandId="repository.save" label="save">
        Save
      </Button>
    </Panel>
  ),
});

const actions = {
  "repository.save": (_context: UIActionContext): void => {
    source.updateState((state) => ({ ...state, dirty: false }));
  },
};

export function createStateApp(): SytuiApp<State> {
  return createApp({ source, actions });
}

export async function runStateApp(): Promise<void> {
  const app = createStateApp();
  try {
    await app.run();
  } finally {
    await app.close();
  }
}

interface Session {
  readonly id: string;
  readonly label: string;
  readonly commandId: "session.open";
  readonly disabled?: boolean;
}

const sessions: readonly Session[] = [
  { id: "one", label: "one", commandId: "session.open" },
  { id: "two", label: "two", commandId: "session.open" },
  { id: "locked", label: "locked", commandId: "session.open", disabled: true },
];
const controller = new ListController({
  items: sessions.map(({ id, label, disabled }) => ({
    id,
    label,
    ...(disabled === undefined ? {} : { disabled }),
  })),
});

const sessionSource = createAppSource<null>({
  initialState: null,
  render: () => <SessionList />,
});

let openedSessionId: string | undefined;
const openedRoutes: string[] = [];

type SessionActivation =
  | { readonly ok: true; readonly id: string }
  | { readonly ok: false; readonly error: string };

function activateSession(id: string): SessionActivation {
  const session = sessions.find((candidate) => candidate.id === id);
  if (session === undefined) return { ok: false, error: `session ${id} is missing` };
  if (session.disabled === true) return { ok: false, error: `session ${id} is disabled` };
  openedSessionId = session.id;
  return { ok: true, id: session.id };
}

const sessionActions = {
  "selection.next": (context: UIActionContext): void => {
    const result = dispatchControllerAction(controller, context);
    if (!result.ok) throw new Error(result.error.code);
    sessionSource.invalidate();
  },
  "session.open": (context: UIActionContext): void => {
    const result = dispatchControllerAction(controller, context);
    if (!result.ok) throw new Error(result.error.code);
    const session = sessions[result.value.snapshot.activeIndex];
    if (session === undefined) throw new Error("selected session is missing");
    const activated = activateSession(session.id);
    if (!activated.ok) throw new Error(activated.error);
    openedRoutes.push(context.inputRoute);
    sessionSource.invalidate();
  },
};

export function SessionList(): UIElement {
  return <List controller={controller} items={sessions} label="sessions" />;
}

const markdown = new MarkdownController();
markdown.append("# Result\n\n");
markdown.append("The answer is arriving one chunk at a time.");

const transcript = new TranscriptController({ maxEntries: 10_000 });
transcript.append({
  id: "tool-1",
  kind: "plain",
  role: "tool",
  content: "running tests",
});

const processes = [
  { id: "worker", name: "worker", cpu: "12%" },
  { id: "editor", name: "editor", cpu: "4%" },
];

export function Output(): UIElement {
  return (
    <Panel label="output" className={cx("col gap-1", "overflow-scroll") ?? "col"}>
      <Markdown controller={markdown} label="result" streaming />
      <Transcript controller={transcript} label="activity" />
      <DataGrid
        label="processes"
        columns={[
          { id: "name", label: "name", width: 20, sortable: true },
          { id: "cpu", label: "cpu", width: 8, align: "right", sortable: true },
        ]}
        rows={processes.map((process) => ({
          id: process.id,
          cells: { name: process.name, cpu: process.cpu },
        }))}
        sortColumnId="cpu"
        sortDirection="descending"
        sortCommandId="processes.sort"
        viewportColumns={80}
      />
    </Panel>
  );
}

export const changes = (
  <Panel
    label="changes"
    className={
      cx("col gap-1", "p-1 bg-surface", "border-border", "focus-within:border-accent") ?? "col"
    }
  >
    <Text className="fg-muted dim">unstaged files</Text>
    <Text className="fg-success bold">3 added</Text>
    <Text className="fg-danger">1 deleted</Text>
  </Panel>
);

export async function testSessionList(): Promise<void> {
  const renderer = renderComponent(sessionSource, {
    actions: sessionActions,
    viewport: { columns: 20, rows: 8 },
  });
  try {
    const sessionsView = renderer.screen.getByRole("list", { name: "sessions" });
    const moved = await renderer.user.keyboard("j");
    const openedByKeyboard = await renderer.user.keyboard(" ");
    if (!moved.ok || !openedByKeyboard.ok) throw new Error("session list input was not accepted");
    const selectedSession = renderer.screen.getByRole("listitem", { name: "two" });
    const openedByPointer = await renderer.user.clickTarget(selectedSession);
    if (!openedByPointer.ok) throw new Error("session list pointer input was not accepted");
    if (sessionsView.role !== "list") throw new Error("session list role was not preserved");
    if (openedSessionId !== "two") throw new Error("the selected session did not open");
    if (!openedRoutes.includes("keyboard") || !openedRoutes.includes("pointer")) {
      throw new Error("keyboard and pointer did not share the selected domain command");
    }
    const disabledSession = sessions.find((session) => session.disabled === true);
    if (disabledSession === undefined) throw new Error("disabled session fixture is missing");
    const disabledView = renderer.screen.getByRole("listitem", { name: disabledSession.label });
    if (disabledView.node?.state.disabled !== true)
      throw new Error("disabled state was not rendered");
    const blocked = activateSession(disabledSession.id);
    if (blocked.ok || blocked.error !== `session ${disabledSession.id} is disabled`) {
      throw new Error("disabled session action was not rejected with its domain ID");
    }
    const ignored = await renderer.user.clickTarget(disabledView);
    if (!ignored.ok || ignored.value.handled)
      throw new Error("disabled pointer action was handled");
  } finally {
    renderer.dispose();
  }
}

void sessionActions;
void openedSessionId;
