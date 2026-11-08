import type { ReactElement } from "react";
import { Badge, Button, Card, Column, Diff, Input, Kbd, List, Row, Text } from "@sytui/react";
import type { ShowcaseControllers, ShowcaseState } from "./index.tsx";
import { DIFF_AFTER, DIFF_BEFORE, SESSIONS } from "./data.ts";

interface DashboardProps {
  readonly state: ShowcaseState;
  readonly controllers: ShowcaseControllers;
  /** Columns available to the whole workspace. */
  readonly columns: number;
}

const SESSIONS_WIDTH = 28;
const INSPECTOR_WIDTH = 36;
const WITH_SESSIONS = 80;
const WITH_INSPECTOR = 112;

const CHANGES = [
  { id: "profiles", file: "profiles.ts", added: "+3", removed: "-1" },
  { id: "storage", file: "storage.ts", added: "+12", removed: "-2" },
  { id: "types", file: "types.ts", added: "+4", removed: "0" },
] as const;

function width(columns: number) {
  return { layout: { width: { kind: "cells" as const, value: columns } } };
}

const TASKS = ["Add profile draft persistence", "Add profile switch tests"] as const;

/** The composed workspace: sessions, a conversation with a diff, and an inspector. */
export function DashboardPage({ state, controllers, columns }: DashboardProps): ReactElement {
  const sessions = columns >= WITH_SESSIONS;
  const inspector = columns >= WITH_INSPECTOR;
  const center =
    columns - 2 - (sessions ? SESSIONS_WIDTH + 1 : 0) - (inspector ? INSPECTOR_WIDTH + 1 : 0);
  return (
    <Row label="workspace" className="row gap-1 p-1 grow">
      {sessions ? <SessionsColumn controllers={controllers} /> : null}
      <Conversation state={state} controllers={controllers} columns={center} />
      {inspector ? <InspectorColumn /> : null}
    </Row>
  );
}

function SessionsColumn({ controllers }: Pick<DashboardProps, "controllers">): ReactElement {
  const active = controllers.sessions.snapshot.items[controllers.sessions.snapshot.activeIndex]?.id;
  return (
    <Column label="sessions" className="col gap-1" style={width(SESSIONS_WIDTH)}>
      <Button label="New session" variant="secondary" commandId="showcase.session.new">
        <Row className="row gap-1 justify-between">
          <Text text="+ New session" />
          <Kbd keys={["Ctrl", "N"]} size="sm" />
        </Row>
      </Button>
      <Row className="row gap-1">
        <Text text="Sessions" weight="semibold" className="fg-heading" />
        <Text text={String(SESSIONS.length)} className="fg-muted" />
      </Row>
      <List
        label="sessions"
        items={SESSIONS.map((item) => ({ ...item, commandId: "sessions.select" }))}
        selectedId={active}
        controller={controllers.sessions}
        maxVisibleItems={SESSIONS.length}
        className="col selected:bg-selection selected:fg-heading focus-within:border-focus"
      />
    </Column>
  );
}

function Conversation({ state, controllers, columns }: DashboardProps): ReactElement {
  return (
    <Column label="conversation" className="col gap-1" style={width(columns)}>
      <Text text="YOU" weight="semibold" className="fg-muted" />
      <Text text="Keep unsaved edits when I switch profiles." className="fg-heading" />
      <Text text="SYPI" weight="semibold" className="fg-focus" />
      <Text text="Drafts are kept per profile and restored." className="fg-heading" />
      <Card
        label="tool summary"
        radius="lg"
        elevation="none"
        className="row gap-1 px-1 bg-surface border-border"
      >
        <Text text="✓" className="fg-success" />
        <Text text="Read 2 files · Updated profile state" className="fg-muted" />
      </Card>
      <Card
        label="profiles.ts diff"
        radius="lg"
        elevation="none"
        className="col gap-0 bg-surface border-border"
      >
        <Row className="row gap-1 px-1">
          <Text text="profiles.ts" weight="semibold" className="fg-heading" />
          <Text text="+3" className="fg-success" />
          <Text text="-1" className="fg-danger" />
        </Row>
        <Diff
          label="profiles.ts changes"
          before={DIFF_BEFORE}
          after={DIFF_AFTER}
          showLineNumbers
          intraline={false}
          columns={Math.max(24, columns - 4)}
          maxLines={9}
        />
      </Card>
      <Card
        label="composer"
        radius="lg"
        elevation="none"
        className="col gap-1 p-1 bg-surface border-border"
      >
        <Row className="row gap-1">
          <Badge
            label="profiles.ts"
            removable
            removeLabel="remove profiles.ts"
            removeCommandId="showcase.chip.remove"
          />
        </Row>
        <Input
          id="showcase.composer"
          label="ask SyPi"
          controller={controllers.composer}
          placeholder="Ask SyPi…"
        />
        <Row className="row gap-1 items-center justify-between">
          <Row className="row gap-1">
            <Button label="add context" variant="ghost" commandId="showcase.toast.open">
              <Text text="+ Context" />
            </Button>
            <Button label="model" variant="ghost" commandId="showcase.palette.open">
              <Text text="GPT-6 Luna ▾" />
            </Button>
          </Row>
          <Button label="Send" variant="primary" commandId="composer.submit">
            <Text text={state.status === "sent" ? "Sent ✓" : "Send"} weight="semibold" />
          </Button>
        </Row>
      </Card>
    </Column>
  );
}

function InspectorColumn(): ReactElement {
  return (
    <Column label="inspector" className="col gap-1" style={width(INSPECTOR_WIDTH)}>
      <Text text="Inspector" size="lg" weight="semibold" className="fg-focus" />
      <Card
        label="changes"
        radius="lg"
        elevation="none"
        className="col gap-1 p-1 bg-surface border-border"
      >
        <Row className="row gap-1">
          <Text text="▾ Changes" weight="semibold" className="fg-heading" />
          <Text text="3 files" className="fg-muted" />
        </Row>
        {CHANGES.map((change) => (
          <Row key={change.id} className="row gap-1 justify-between">
            <Text text={change.file} className="fg-text" />
            <Row className="row gap-1">
              <Text text={change.added} className="fg-success" />
              <Text text={change.removed} className="fg-danger" />
            </Row>
          </Row>
        ))}
      </Card>
      <Card
        label="tasks"
        radius="lg"
        elevation="none"
        className="col gap-1 p-1 bg-surface border-border"
      >
        <Row className="row gap-1">
          <Text text="▸ Tasks" weight="semibold" className="fg-heading" />
          <Text text="2 active" className="fg-muted" />
        </Row>
        {TASKS.map((task) => (
          <Text key={task} text={`○ ${task}`} className="fg-text" />
        ))}
      </Card>
    </Column>
  );
}
