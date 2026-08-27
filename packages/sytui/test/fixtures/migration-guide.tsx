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

const sessions = [
  { id: "one", label: "one", commandId: "session.open" },
  { id: "two", label: "two", commandId: "session.open" },
] as const;
const controller = new ListController({
  items: sessions.map(({ id, label }) => ({ id, label })),
});

const sessionSource = createAppSource<null>({
  initialState: null,
  render: () => <SessionList />,
});

let openedSessionId: string | undefined;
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
    openedSessionId = session.id;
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
    const moved = await renderer.user.keyboard("ArrowDown");
    const opened = await renderer.user.keyboard("Enter");
    if (!moved.ok || !opened.ok) throw new Error("session list input was not accepted");
    if (sessionsView.role !== "list") throw new Error("session list role was not preserved");
    if (openedSessionId !== "two") throw new Error("the selected session did not open");
  } finally {
    renderer.dispose();
  }
}

void sessionActions;
void openedSessionId;
