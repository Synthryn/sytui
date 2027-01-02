import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  Button,
  FocusScope,
  GridList,
  GridListItem,
  ListBox,
  ListBoxItem,
  Menu,
  MenuItem,
  MenuTrigger,
  Popover,
  useDragAndDrop,
  useFocusManager,
} from "../src/index.ts";
import { useMotionFrame } from "../src/components/shared/motion.ts";
import { render, type RenderResult } from "../src/testing.ts";
import { defaultTailwindCompiler } from "../src/tailwind/default-compiler.ts";

// Several apps in one process.
const open: RenderResult[] = [];
const start = async (element: Parameters<typeof render>[0]): Promise<RenderResult> => {
  const view = await render(element, { columns: 40, rows: 14 });
  open.push(view);
  return view;
};
const closeAll = async (): Promise<void> => {
  for (const view of open.splice(0)) await view.unmount();
};

function Letters(props: { readonly letters: readonly string[]; readonly onInsert?: () => void }) {
  const { onInsert } = props;
  const { dragAndDropHooks } = useDragAndDrop({
    getItems: (keys) => [...keys].map((key) => ({ "text/plain": String(key) })),
    ...(onInsert === undefined ? {} : { onInsert }),
  });
  return (
    <ListBox aria-label="Letters" dragAndDropHooks={dragAndDropHooks}>
      {props.letters.map((letter) => (
        <ListBoxItem key={letter} id={letter}>
          {letter}
        </ListBoxItem>
      ))}
    </ListBox>
  );
}

describe("the compiler the apps share", () => {
  afterEach(closeAll);

  it("knows only the apps that are open", async () => {
    const compiler = await defaultTailwindCompiler();
    let listening = 0;
    const subscribe = compiler.onChange.bind(compiler);
    vi.spyOn(compiler, "onChange").mockImplementation((listener) => {
      listening += 1;
      const unsubscribe = subscribe(listener);
      return () => {
        listening -= 1;
        unsubscribe();
      };
    });
    await start(<Button>first</Button>);
    expect(listening).toBe(1);
    await start(<Button>second</Button>);
    expect(listening).toBe(2);
    await closeAll();
    expect(listening).toBe(0);
    vi.restoreAllMocks();
  });
});

describe("a drag in one app", () => {
  afterEach(closeAll);

  it("stays in its app while another app has a list at the same cells", async () => {
    let inserted = 0;
    const mine = await start(<Letters letters={["alpha", "beta"]} />);
    const other = await start(
      <Letters letters={["gamma", "delta"]} onInsert={() => (inserted += 1)} />,
    );
    const before = other.frame();
    await mine.user.pointer({ target: mine.getByText("alpha"), action: "down" });
    await mine.user.pointer({ target: mine.getByText("beta"), action: "move" });
    expect(other.frame()).toBe(before);
    await mine.user.pointer({ target: mine.getByText("beta"), action: "up" });
    expect(inserted).toBe(0);
  });

  it("offers the keyboard only the lists of its own app", async () => {
    let inserted = 0;
    const mine = await start(<Letters letters={["alpha", "beta"]} />);
    await start(<Letters letters={["gamma", "delta"]} onInsert={() => (inserted += 1)} />);
    await mine.user.keyboard("{Tab}{Enter}");
    await mine.user.keyboard("{Tab}{Enter}");
    expect(inserted).toBe(0);
  });

  it("leaves the other app free to drag as well", async () => {
    let inserted = 0;
    const list = <Letters letters={["alpha", "beta", "gamma"]} onInsert={() => (inserted += 1)} />;
    const views = [await start(list), await start(list)];
    const from = { column: 1, row: 0 };
    const to = { column: 1, row: 2 };
    for (const { user } of views) {
      await user.pointer({ ...from, action: "down" });
      await user.pointer({ ...to, action: "move" });
    }
    for (const { user } of views) await user.pointer({ ...to, action: "up" });
    expect(inserted).toBe(2);
  });
});

function Other() {
  const [count, setCount] = useState(0);
  return (
    <div>
      <Button>first</Button>
      <Button onPress={() => setCount(count + 1)}>second</Button>
      {Array.from({ length: count }, (_, index) => (
        <div key={index}>line</div>
      ))}
    </div>
  );
}

/** Starts `element`, then another app, whose second button has the focus. */
const older = async (
  element: Parameters<typeof render>[0],
): Promise<{ readonly view: RenderResult; readonly other: RenderResult }> => {
  const view = await start(element);
  const other = await start(<Other />);
  await other.user.keyboard("{Tab}{Tab}");
  return { view, other };
};

/** A button that opens a scope, which closes itself. */
function Scoped() {
  const [isOpen, setOpen] = useState(false);
  return (
    <div>
      <Button onPress={() => setOpen(true)}>open</Button>
      {isOpen ? (
        <FocusScope restoreFocus autoFocus>
          <Button onPress={() => setOpen(false)}>close</Button>
        </FocusScope>
      ) : null}
    </div>
  );
}

describe("the focus of an app that is not the newest", () => {
  afterEach(closeAll);

  it("moves from a row to its buttons", async () => {
    const { view } = await older(
      <GridList aria-label="Files">
        <GridListItem id="readme" textValue="readme">
          <Button>rename</Button>
        </GridListItem>
      </GridList>,
    );
    await view.user.keyboard("{Tab}{ArrowRight}");
    expect(view.focused()?.name).toBe("rename");
  });

  it("returns to where it was when a scope closes", async () => {
    const { view, other } = await older(<Scoped />);
    await view.user.keyboard("{Tab}{Enter}");
    expect(view.focused()?.name).toBe("close");
    await other.user.keyboard("{Shift+Tab}");
    await view.user.keyboard("{Enter}");
    expect(view.focused()?.name).toBe("open");
    expect(other.focused()?.name).toBe("first");
  });

  it("is what useFocusManager moves and reads", async () => {
    const seen: (string | null | undefined)[] = [];
    function Next() {
      const focus = useFocusManager();
      return (
        <Button
          onPress={() => {
            seen.push(focus.getFocused()?.id);
            focus.focusNext();
          }}
          id="next"
        >
          next
        </Button>
      );
    }
    const { view } = await older(
      <div>
        <Next />
        <Button>target</Button>
      </div>,
    );
    await view.user.keyboard("{Tab}{Enter}");
    expect(seen).toEqual(["next"]);
    expect(view.focused()?.name).toBe("target");
  });

  it("steps on from a menu that Tab closes", async () => {
    const { view, other } = await older(
      <div>
        <MenuTrigger>
          <Button>menu</Button>
          <Popover>
            <Menu aria-label="Actions">
              <MenuItem id="copy">copy</MenuItem>
            </Menu>
          </Popover>
        </MenuTrigger>
        <Button>after</Button>
      </div>,
    );
    await view.user.keyboard("{Tab}{Enter}");
    expect(view.focused()?.name).toBe("copy");
    await other.user.keyboard("{Enter}");
    await view.user.keyboard("{Tab}");
    expect(view.focused()?.name).toBe("after");
  });
});

function Ticks() {
  const { frame, probe } = useMotionFrame(true);
  return (
    <div>
      {probe}
      {`frame ${String(frame)}`}
    </div>
  );
}

const ticksOf = ({ frame }: RenderResult): number => Number(/frame (\d+)/u.exec(frame())?.[1]);

describe("a window that loses the focus", () => {
  afterEach(async () => {
    await closeAll();
    vi.useRealTimers();
  });

  it("slows the motion of its own app and of no other", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const mine = await start(<Ticks />);
    const other = await start(<Ticks />);
    await other.user.feed("\u001b[O");
    vi.advanceTimersByTime(800);
    await mine.user.advanceTime(0);
    await other.user.advanceTime(0);
    expect(ticksOf(mine)).toBe(10);
    expect(ticksOf(other)).toBeLessThan(4);
  });
});
