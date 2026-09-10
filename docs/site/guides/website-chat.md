# Website-style chat layout

## Build the screen from public surfaces

Keep the same hierarchy you would use on a website, but let SyTUI measure it
in terminal cells: a full canvas, a centered bounded stage, a wide transcript
with context, and a compact composer at the bottom. Use semantic theme tokens
and `className` utilities instead of terminal escape sequences or hand-written
cell geometry.

Pass `CHAT_THEME` and `CHAT_ACTIONS` to `runApp` or `createApp` so the host
resolves these tokens and commands; the view itself remains independent of
terminal escape sequences.

```tsx
/** @jsxImportSource sytui */

import { cx, defineTheme, type UIElement } from "sytui";
import {
  AppShell,
  Button,
  Composer,
  createActionBinding,
  Panel,
  Stack,
  Text,
  ToastStack,
  Transcript,
  withUIThemeGlyphs,
} from "sytui/ui";

export const CHAT_THEME = withUIThemeGlyphs(
  defineTheme({
    id: "chat",
    mode: "dark",
    colorDepth: "ansi256",
    tokens: {
      canvas: "black",
      surface: "black",
      raised: "bright-black",
      text: "white",
      muted: "bright-black",
      heading: "bright-white",
      accent: "cyan",
      focus: "bright-cyan",
      selection: "blue",
      border: "bright-black",
      success: "green",
      warning: "yellow",
      danger: "red",
    },
    utilityAliases: {
      card: "col gap-1 p-1 bg-surface border-border",
    },
    glyphs: {},
  }),
);

const contextBinding = createActionBinding({
  commandId: "chat.context.toggle",
  title: "toggle context",
  keyboardRoutes: [{ keys: ["Control+K"] }],
  pointerRoutes: [{ gesture: "activate", button: "primary" }],
});

export const CHAT_ACTIONS = Object.freeze({
  "chat.context.toggle": (): void => undefined,
  "chat.send": (): void => undefined,
});

export function WebsiteChat({ columns }: { columns: number }): UIElement {
  const narrow = columns < 80;
  return (
    <AppShell columns={columns} rows={24} label="assistant workspace">
      <Panel className={cx("col w-full h-full bg-canvas")} label="chat canvas">
        <Panel
          className={cx("col w-full h-full justify-center items-center", narrow && "items-stretch")}
          label="chat stage"
        >
          <Panel
            className={cx("col gap-1 p-1 bg-surface border-border", !narrow && "w-72")}
            label="conversation"
          >
            <Stack
              className={cx("gap-1 w-full", narrow ? "col" : "row")}
              direction={narrow ? "column" : "row"}
              label="conversation body"
            >
              <Panel className={cx("col grow overflow-scroll")} label="transcript">
                <Text className="fg-accent bold" text="Assistant" />
                <Transcript
                  columns={columns}
                  label="messages"
                  entries={[
                    {
                      id: "welcome",
                      kind: "plain",
                      role: "assistant",
                      content: "What would you like to explore?",
                    },
                  ]}
                />
              </Panel>
              <Panel className={cx("col w-20 bg-raised")} label="context">
                <Text className="fg-muted" text="Context" />
                <Text className="fg-text" text="3 files - ready" />
                <Button bindings={[contextBinding]} label="toggle context">
                  Toggle
                </Button>
              </Panel>
            </Stack>
            <Composer
              className={cx("w-full bg-surface border-border")}
              columns={columns}
              height={2}
              label="message composer"
              placeholder="Ask a question"
              showCancel={false}
              submitCommandId="chat.send"
            />
          </Panel>
        </Panel>
      </Panel>
      <ToastStack
        columns={columns}
        items={[{ id: "saved", message: "Draft saved", tone: "success" }]}
        label="notifications"
      />
    </AppShell>
  );
}
```

The stage uses `w-72` only when the viewport has room and remains full width
below 80 columns. The inner row gives the transcript room to grow while the
context panel stays compact; at 40 and 20 columns it stacks without changing
the application state. `AppShell` owns the full measured canvas, and the
`ToastStack` remains an independent notification surface.

## Share commands across keyboard and pointer input

`Composer` publishes `chat.send` and its editor routes `Control+Enter` through
the same command as pointer activation on the send control.
The context button uses one `chat.context.toggle` binding with both keyboard
and primary-pointer routes. Register those command IDs once in the app's
public `actions` map (the recipe exports `CHAT_ACTIONS` as a starting point);
do not put callbacks in view code. See the
[navigation and overlays recipe](navigation-overlays.md) and the
[facade reference](../reference/facade.md) for command registration.

## Check the four terminal widths

Render the same `WebsiteChat` view at 120, 80, 40, and 20 columns. Assert
semantic names and bounded frame dimensions, not pixel positions or escape
sequences:

Keep the primary path className-first. If a host must integrate a measured
terminal protocol or a custom surface, use the documented advanced escape
hatch only at that boundary; do not replace this layout with raw ANSI or cell
arithmetic. For the styling vocabulary, see [themes and utilities](themes-utilities.md).
