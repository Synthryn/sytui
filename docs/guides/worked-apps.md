# Three worked apps

Three whole programs to copy: a to-do list, a chat and a dashboard. Each one is a single file. Save
it as `src/main.tsx` in a project made with `sytui starter` (see [Getting started](../getting-started.md))
and run `npx sytui dev src/main.tsx`. Ctrl+C leaves an app.

## To-do list

A form adds a task, a checkbox finishes it and a button removes the finished ones. `Form` calls
`onSubmit` for Enter in the field and for a press on the submit button.

```tsx
import { useState } from "react";
import { Button, Checkbox, Form, Input, run, TextField } from "@synthryn/sytui";

interface Task {
  readonly id: number;
  readonly title: string;
  readonly done: boolean;
}

function TodoList() {
  const [tasks, setTasks] = useState<readonly Task[]>([]);
  const [draft, setDraft] = useState("");
  const [nextId, setNextId] = useState(1);
  const open = tasks.filter((task) => !task.done).length;

  const add = () => {
    const title = draft.trim();
    if (title === "") return;
    setTasks((all) => [...all, { id: nextId, title, done: false }]);
    setNextId(nextId + 1);
    setDraft("");
  };
  const toggle = (id: number, done: boolean) =>
    setTasks((all) => all.map((task) => (task.id === id ? { ...task, done } : task)));

  return (
    <div className="flex flex-col h-full w-full gap-1 p-1 bg-background text-foreground">
      <div className="flex flex-row justify-between">
        <span className="font-bold text-primary">To do</span>
        <span className="text-muted-foreground">{`${String(open)} open`}</span>
      </div>
      <Form aria-label="New task" className="flex flex-row items-center gap-1" onSubmit={add}>
        <TextField
          aria-label="Task"
          value={draft}
          onChange={setDraft}
          autoFocus
          className="flex-1 min-w-0"
        >
          <Input placeholder="What needs doing?" />
        </TextField>
        <Button type="submit">Add</Button>
      </Form>
      <div className="flex flex-col flex-1 overflow-y-auto">
        {tasks.length === 0 ? (
          <span className="text-muted-foreground">Nothing to do.</span>
        ) : (
          tasks.map((task) => (
            <Checkbox
              key={task.id}
              isSelected={task.done}
              onChange={(done) => toggle(task.id, done)}
            >
              {task.title}
            </Checkbox>
          ))
        )}
      </div>
      <Button
        variant="secondary"
        isDisabled={open === tasks.length}
        onPress={() => setTasks((all) => all.filter((task) => !task.done))}
      >
        Remove finished
      </Button>
    </div>
  );
}

await run(<TodoList />).waitUntilExit();
```

## Chat

[`VirtualFeed`](api.md#virtualfeed) mounts only the messages near the viewport and stays at the
newest one while you are there. Scroll up and it holds your place; the button brings you back. The
reply here is a timer that adds one word at a time; put your own stream in `streamReply`.

```tsx
import { useEffect, useRef, useState } from "react";
import {
  Button,
  Form,
  Input,
  run,
  TextField,
  VirtualFeed,
  type VirtualFeedHandle,
} from "@synthryn/sytui";

interface Message {
  readonly id: number;
  readonly from: "You" | "Assistant";
  readonly text: string;
}

/** Calls `chunk` for each piece of the answer and `done` once. Returns a function that stops it. */
function streamReply(prompt: string, chunk: (text: string) => void, done: () => void) {
  const words = `You said: ${prompt}`.split(" ");
  let next = 0;
  const timer = setInterval(() => {
    const word = words[next++];
    if (word === undefined) {
      clearInterval(timer);
      done();
    } else chunk(`${word} `);
  }, 60);
  return () => clearInterval(timer);
}

function Chat() {
  const [messages, setMessages] = useState<readonly Message[]>([]);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [atTail, setAtTail] = useState(true);
  const feed = useRef<VirtualFeedHandle>(null);
  const stop = useRef<() => void>(undefined);

  // A reply that is still running must not outlive the view.
  useEffect(() => () => stop.current?.(), []);

  const send = () => {
    const prompt = draft.trim();
    if (prompt === "" || busy) return;
    const answer = messages.length + 1;
    setDraft("");
    setBusy(true);
    setMessages((all) => [
      ...all,
      { id: answer - 1, from: "You", text: prompt },
      { id: answer, from: "Assistant", text: "" },
    ]);
    stop.current = streamReply(
      prompt,
      (piece) =>
        setMessages((all) =>
          all.map((message) =>
            message.id === answer ? { ...message, text: message.text + piece } : message,
          ),
        ),
      () => setBusy(false),
    );
  };

  return (
    <div className="flex flex-col h-full w-full gap-1 p-1 bg-background text-foreground">
      <VirtualFeed
        ref={feed}
        aria-label="Messages"
        items={messages}
        getKey={(message) => message.id}
        onTailChange={setAtTail}
        className="flex flex-col flex-1 border border-border px-1"
        renderItem={(message) => (
          <div className="flex flex-col pb-1">
            <span className="font-bold">{message.from}</span>
            <span>{message.text === "" ? "..." : message.text}</span>
          </div>
        )}
      />
      {atTail ? null : (
        <Button variant="secondary" onPress={() => feed.current?.jumpToTail()}>
          Jump to latest
        </Button>
      )}
      <Form aria-label="Composer" className="flex flex-row items-center gap-1" onSubmit={send}>
        <TextField
          aria-label="Message"
          value={draft}
          onChange={setDraft}
          autoFocus
          className="flex-1 min-w-0"
        >
          <Input placeholder="Type a message and press Enter" />
        </TextField>
        <Button type="submit" isDisabled={busy || draft.trim() === ""}>
          Send
        </Button>
      </Form>
    </div>
  );
}

await run(<Chat />).waitUntilExit();
```

## Dashboard

Cards for the figures, tabs for the period, meters for shares and a table with a `Column` per
heading and a `Row` per record. Tab reaches the tabs and the table; the arrow keys move inside
them.

```tsx
import { useState } from "react";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Cell,
  Column,
  Meter,
  Row,
  run,
  Tab,
  Table,
  TableBody,
  TableHeader,
  TabList,
  TabPanel,
  Tabs,
} from "@synthryn/sytui";

const PERIODS = [
  { id: "day", name: "Today", requests: "1.2M", errors: "0.04%" },
  { id: "week", name: "This week", requests: "8.1M", errors: "0.07%" },
] as const;

const REGIONS = [
  ["Europe", 62],
  ["America", 31],
  ["Asia", 7],
] as const;

const RELEASES = [
  { service: "api", version: "4.2.0", status: "live" },
  { service: "billing", version: "1.9.3", status: "rolling out" },
  { service: "search", version: "2.0.1", status: "failed" },
] as const;

function Figure({ name, value }: { readonly name: string; readonly value: string }) {
  return (
    <Card className="flex-1">
      <CardHeader>
        <CardTitle>{name}</CardTitle>
      </CardHeader>
      <CardContent>
        <span className="font-bold text-primary">{value}</span>
      </CardContent>
    </Card>
  );
}

function Dashboard() {
  const [period, setPeriod] = useState<string>("day");

  return (
    <div className="flex flex-col h-full w-full gap-1 p-1 overflow-y-auto bg-background text-foreground">
      <Tabs selectedKey={period} onSelectionChange={(key) => setPeriod(String(key))}>
        <TabList aria-label="Period">
          {PERIODS.map(({ id, name }) => (
            <Tab key={id} id={id}>
              {name}
            </Tab>
          ))}
        </TabList>
        {PERIODS.map(({ id, requests, errors }) => (
          <TabPanel key={id} id={id}>
            <div className="flex flex-row gap-2">
              <Figure name="Requests" value={requests} />
              <Figure name="Errors" value={errors} />
            </div>
          </TabPanel>
        ))}
      </Tabs>
      <div className="flex flex-col">
        {REGIONS.map(([name, share]) => (
          <div key={name} className="flex flex-row gap-2">
            <span className="w-[10ch] text-muted-foreground">{name}</span>
            <Meter aria-label={name} value={share} barWidth={30} />
          </div>
        ))}
      </div>
      <Table aria-label="Releases">
        <TableHeader>
          <Column id="service" isRowHeader>
            Service
          </Column>
          <Column id="version">Version</Column>
          <Column id="status">Status</Column>
        </TableHeader>
        <TableBody>
          {RELEASES.map(({ service, version, status }) => (
            <Row key={service} id={service}>
              <Cell>{service}</Cell>
              <Cell>{version}</Cell>
              <Cell>{status}</Cell>
            </Row>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

await run(<Dashboard />).waitUntilExit();
```

## Next steps

- Test an app without a terminal: [testing in CI](testing-ci.md).
- Every component and its props: [the public API guide](api.md).
