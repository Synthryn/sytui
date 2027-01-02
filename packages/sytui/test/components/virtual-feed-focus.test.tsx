/** @jsxImportSource @synthryn/sytui */
import { createRef, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { afterEach, describe, expect, it } from "vitest";
import {
  Button,
  Calendar,
  CalendarCell,
  CalendarGrid,
  CalendarGridBody,
  DateField,
  DateInput,
  DateSegment,
  Dialog,
  DialogTrigger,
  FocusScope,
  HoverCard,
  HoverCardTrigger,
  Input,
  Link,
  ListBox,
  ListBoxItem,
  Menu,
  MenuItem,
  MenuTrigger,
  Modal,
  Popover,
  Tag,
  TagGroup,
  TagList,
  TextField,
  Toast,
  ToastContent,
  ToastQueue,
  ToastRegion,
} from "../../src/index.ts";
import { getFocused } from "../../src/direct-focus.ts";
import { VirtualFeed, type VirtualFeedHandle } from "../../src/components/virtual-feed/index.ts";
import type { DirectHandle } from "../../src/react/index.ts";
import { render, type RenderResult } from "../../src/testing.ts";
import { focusedText } from "./list-support.ts";
import { settleFeed, upTo } from "./virtual-feed-support.tsx";

interface App {
  readonly result: RenderResult;
  readonly feed: () => VirtualFeedHandle;
  readonly add: (count: number) => Promise<void>;
  readonly toast: (text: string) => void;
  readonly showDialog: (shown: boolean) => void;
}

let result: RenderResult | null = null;

/** A feed of messages of one line, `special` ones with something under it, over a composer. */
async function open(
  count: number,
  special: (id: number) => ReactNode,
  dialog?: (close: () => void) => ReactNode,
  rows = 20,
): Promise<App> {
  const handle = createRef<VirtualFeedHandle>();
  const app: { add?: (count: number) => void; show?: (shown: boolean) => void } = {};
  const toasts = new ToastQueue<string>();
  const Chat = (): ReactNode => {
    const [length, add] = useState(count);
    const [shown, show] = useState(false);
    app.add = add;
    app.show = show;
    return (
      <div className="flex flex-col h-full w-full">
        <div className="flex-1 min-h-0">
          <VirtualFeed
            ref={handle}
            aria-label="feed"
            items={upTo(length)}
            getKey={(id) => id}
            renderItem={(id) => (
              <div className="flex flex-col items-start">
                <div>{`m${id}`}</div>
                {special(id)}
              </div>
            )}
          />
        </div>
        <Button>composer</Button>
        <Modal isOpen={shown} onOpenChange={show}>
          <Dialog aria-label="dialog">{dialog?.(() => show(false))}</Dialog>
        </Modal>
        <ToastRegion queue={toasts}>
          {({ toast }) => (
            <Toast toast={toast}>
              <ToastContent>{toast.content}</ToastContent>
              <Button slot="close">x</Button>
            </Toast>
          )}
        </ToastRegion>
      </div>
    );
  };
  const rendered = await render(<Chat />, { columns: 40, rows });
  result = rendered;
  await settleFeed(rendered, 20);
  return {
    result: rendered,
    feed: () => {
      if (handle.current === null) throw new Error("the feed is gone");
      return handle.current;
    },
    add: async (more) => {
      app.add?.(count + more);
      await settleFeed(rendered, 20);
    },
    toast: (text) => void toasts.add(text),
    showDialog: (shown) => app.show?.(shown),
  };
}

/** The message at the top of the screen. */
const top = (app: App): number => Number(/m(\d+)/u.exec(app.result.frame())?.[1]);

async function unmount(): Promise<void> {
  await result?.unmount();
  result = null;
}

/** Long enough for an overlay to be gone. */
async function closed(app: App): Promise<void> {
  await settleFeed(app.result, 20);
  await app.result.user.advanceTime(400);
  await settleFeed(app.result, 20);
}

const escape = ({ result: { user } }: App): Promise<void> => user.keyboard("{Escape}");
const press =
  (name: string) =>
  ({ result: { user, getByText } }: App): Promise<void> =>
    user.press(getByText(name));

interface Closing {
  readonly what: string;
  /** What opens it, in message 158. */
  readonly trigger: ReactNode;
  /** A text only it shows. */
  readonly shows: string;
  /** How many messages come while it is open. */
  readonly arriving: number;
  readonly open: (app: App) => Promise<void>;
  readonly close: (app: App) => unknown;
}

const dialogTrigger = (
  <DialogTrigger>
    <Button>open</Button>
    <Popover>
      <Dialog aria-label="popover">
        <Button slot="close">done</Button>
      </Dialog>
    </Popover>
  </DialogTrigger>
);
const menuTrigger = (
  <MenuTrigger>
    <Button>open</Button>
    <Popover>
      <Menu aria-label="menu">
        <MenuItem id="one">one</MenuItem>
        <MenuItem id="two">two</MenuItem>
      </Menu>
    </Popover>
  </MenuTrigger>
);

const hoverCardTrigger = (
  <HoverCardTrigger delay={0}>
    <Link>open</Link>
    <HoverCard aria-label="card">
      <Button>inside</Button>
    </HoverCard>
  </HoverCardTrigger>
);

/** More messages than fit on the screen take what it stands at out of view. */
const LEAVES = 30;

const CLOSINGS: readonly Closing[] = [
  {
    what: "a popover closed by its button",
    trigger: dialogTrigger,
    shows: "done",
    arriving: 6,
    open: press("open"),
    close: press("done"),
  },
  {
    what: "a popover closed with Escape",
    trigger: dialogTrigger,
    shows: "done",
    arriving: 6,
    open: press("open"),
    close: escape,
  },
  {
    what: "a popover closed with Escape, its button out of view",
    trigger: dialogTrigger,
    shows: "done",
    arriving: LEAVES,
    open: press("open"),
    close: escape,
  },
  {
    what: "a menu closed by its item",
    trigger: menuTrigger,
    shows: "two",
    arriving: 6,
    open: press("open"),
    close: press("two"),
  },
  {
    what: "a menu closed with Escape",
    trigger: menuTrigger,
    shows: "two",
    arriving: 6,
    open: press("open"),
    close: escape,
  },
  {
    what: "a menu closed with Escape, its button out of view",
    trigger: menuTrigger,
    shows: "two",
    arriving: LEAVES,
    open: press("open"),
    close: escape,
  },
  {
    what: "a hover card closed by its trigger leaving the view",
    trigger: hoverCardTrigger,
    shows: "inside",
    arriving: LEAVES,
    open: async (app) => {
      await press("composer")(app);
      // The first one shows where the focus is.
      await app.result.user.keyboard("{Shift>}{Tab}{Tab}{/Shift}");
      await settleFeed(app.result, 20);
      await app.result.user.keyboard("{Tab}");
      expect(focusedText()).toBe("inside");
    },
    close: () => undefined,
  },
  {
    what: "the last toast",
    trigger: <Button>open</Button>,
    shows: "saved",
    arriving: LEAVES,
    open: async (app) => {
      await press("open")(app);
      app.toast("saved");
      await settleFeed(app.result, 20);
    },
    close: ({ result: { user } }) => user.keyboard("{F6}{Enter}"),
  },
];

const DIALOG_CLOSINGS: readonly {
  readonly what: string;
  readonly close: (app: App) => unknown;
}[] = [
  { what: "its button", close: press("ok") },
  { what: "Escape", close: escape },
  { what: "the app", close: (app) => app.showDialog(false) },
];

const inMessage =
  (at: number, control: ReactNode) =>
  (id: number): ReactNode =>
    id === at ? control : null;
const at158 = (control: ReactNode): ((id: number) => ReactNode) => inMessage(158, control);
const okButton = (close: () => void): ReactNode => <Button onPress={close}>ok</Button>;

describe("focus that goes back into a VirtualFeed at its end", () => {
  afterEach(unmount);

  it.each(DIALOG_CLOSINGS)("moves nothing after a dialog is closed by $what", async ({ close }) => {
    const app = await open(160, at158(<Button>copy</Button>), okButton);
    await press("copy")(app);
    await app.add(30);
    app.showDialog(true);
    await settleFeed(app.result, 20);
    expect(app.feed().isAtTail()).toBe(true);
    await close(app);
    await closed(app);
    await app.add(36);
    expect(app.result.queryByText("ok")).toBeNull();
    expect(app.feed().isAtTail()).toBe(true);
    expect(app.result.frame()).toContain("m195");
  });

  it.each(CLOSINGS)("moves nothing after $what", async (closing) => {
    const app = await open(160, at158(closing.trigger));
    await closing.open(app);
    expect(app.result.queryByText(closing.shows)).not.toBeNull();
    await app.add(closing.arriving);
    await closing.close(app);
    await closed(app);
    expect(app.result.queryByText(closing.shows)).toBeNull();
    expect(focusedText()).toBe("open");
    expect(app.feed().isAtTail()).toBe(true);
    await app.add(36);
    expect(app.feed().isAtTail()).toBe(true);
    expect(app.result.frame()).toContain("m195");
  });
});

describe("focus that goes back to a page scrolled meanwhile", () => {
  afterEach(unmount);

  it.each(DIALOG_CLOSINGS)("leaves it where it is after $what", async ({ close }) => {
    const box = createRef<DirectHandle>();
    const app: { show?: (shown: boolean) => void } = {};
    const Page = (): ReactNode => {
      const [shown, show] = useState(false);
      app.show = show;
      return (
        <div ref={box} className="flex flex-col h-full w-full overflow-y-auto">
          <Button className="shrink-0">first</Button>
          {upTo(60).map((line) => (
            <div key={line} className="shrink-0">{`m${line}`}</div>
          ))}
          <Modal isOpen={shown} onOpenChange={show}>
            <Dialog aria-label="dialog">{okButton(() => show(false))}</Dialog>
          </Modal>
        </div>
      );
    };
    const rendered = await render(<Page />, { columns: 40, rows: 20 });
    result = rendered;
    const view: App = {
      result: rendered,
      feed: () => {
        throw new Error("a page has no feed");
      },
      add: () => Promise.resolve(),
      toast: () => undefined,
      showDialog: (shown) => app.show?.(shown),
    };
    await press("first")(view);
    box.current?.scrollTo(20);
    app.show?.(true);
    await settleFeed(rendered, 20);
    await close(view);
    await closed(view);
    expect(rendered.queryByText("ok")).toBeNull();
    expect(getFocused()?.getRect()?.row).toBeLessThan(0);
    expect(box.current?.getScroll()?.offset.row).toBe(20);
  });
});

/** Calls `focus()` itself as it mounts, in the frame that first shows it. */
function FocusesItself(): ReactNode {
  const button = useRef<DirectHandle>(null);
  useLayoutEffect(() => button.current?.focus(), []);
  return <Button ref={button}>allow</Button>;
}

const AUTO_FOCUS: readonly { readonly what: string; readonly control: ReactNode }[] = [
  { what: "a Button", control: <Button autoFocus>allow</Button> },
  {
    what: "an element",
    control: (
      <div tabIndex={0} autoFocus>
        allow
      </div>
    ),
  },
  {
    what: "a TextField",
    control: (
      <TextField aria-label="reason" autoFocus>
        <Input />
      </TextField>
    ),
  },
  {
    what: "a DateField",
    control: (
      <DateField aria-label="until" autoFocus>
        <DateInput>{(segment) => <DateSegment segment={segment} />}</DateInput>
      </DateField>
    ),
  },
  {
    what: "a FocusScope",
    control: (
      <FocusScope autoFocus>
        <Button>allow</Button>
      </FocusScope>
    ),
  },
  {
    what: "a ListBox",
    control: (
      <ListBox aria-label="answer" autoFocus>
        <ListBoxItem id="allow">allow</ListBoxItem>
        <ListBoxItem id="deny">deny</ListBoxItem>
      </ListBox>
    ),
  },
  {
    what: "a TagGroup",
    control: (
      <TagGroup aria-label="tags" autoFocus>
        <TagList>
          <Tag id="one" textValue="one">
            one
          </Tag>
        </TagList>
      </TagGroup>
    ),
  },
  {
    what: "a Calendar",
    control: (
      <Calendar aria-label="day" autoFocus>
        <CalendarGrid>
          <CalendarGridBody>{(date) => <CalendarCell date={date} />}</CalendarGridBody>
        </CalendarGrid>
      </Calendar>
    ),
  },
];

describe("a control with autoFocus in a message of a VirtualFeed", () => {
  afterEach(unmount);

  it.each(AUTO_FOCUS)("lets the wheel go past: $what", async ({ control }) => {
    // Tall enough that a message is on screen beside the calendar.
    const app = await open(200, inMessage(100, control), undefined, 32);
    await press("composer")(app);
    const steps: number[] = [];
    for (let turn = 0; turn < 40; turn += 1) {
      const before = top(app);
      await app.result.user.scroll(app.result.getByText(`m${before}`), -3);
      await settleFeed(app.result, 6);
      steps.push(before - top(app));
    }
    expect(Math.max(...steps)).toBe(3);
    expect(top(app)).toBeLessThan(100);
  });

  it.each(AUTO_FOCUS)("lets the feed open at its end: $what", async ({ control }) => {
    const app = await open(160, inMessage(138, control));
    expect(app.feed().isAtTail()).toBe(true);
    expect(app.result.frame()).toContain("m159");
  });

  it.each(AUTO_FOCUS)("leaves a reader further up alone: $what", async ({ control }) => {
    const app = await open(160, inMessage(160, control));
    app.feed().scrollBy(-15);
    await settleFeed(app.result, 20);
    const before = top(app);
    await app.add(1);
    expect(top(app)).toBe(before);
  });

  it("is scrolled to where the app calls focus() itself", async () => {
    const app = await open(160, inMessage(160, <FocusesItself />));
    app.feed().scrollBy(-15);
    await settleFeed(app.result, 20);
    await app.add(1);
    expect(app.result.frame()).toContain("allow");
  });
});
