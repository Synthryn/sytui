import { StrictMode, useSyncExternalStore, type ReactElement } from "react";
import { describe, expect, it, vi } from "vitest";
import { CommandRegistry } from "../../sytui-core/src/index.ts";
import { DialogController, TextInputController } from "../../sytui-controllers/src/index.ts";
import * as UI from "@sytui/react";
import { testRender } from "../../sytui-testing/src/index.ts";
import { reactRootFrameSource } from "../../sytui/src/react-root-source.ts";

describe("React CommandPalette native query input", () => {
  it.each(["registry", "inspection", "authored"] as const)(
    "filters typed queries and preserves %s activation identity",
    async (source) => {
      const registry = new CommandRegistry();
      expect(
        registry.register({
          id: "project.profiles",
          title: "Profiles",
          source: "application",
          keyboardRoutes: [{ keys: [{ key: "p" }] }],
        }),
      ).toMatchObject({ ok: true });
      const query = new TextInputController();
      const dialog = new DialogController({ open: true, invokerId: "palette-invoker" });
      const subscribeQuery = (listener: () => void): (() => void) => query.subscribe(listener);
      const subscribeDialog = (listener: () => void): (() => void) => dialog.subscribe(listener);
      const select = vi.fn<UI.CollectionSelectionHandler>();
      const action = vi.fn<UI.UIActionHandler>();
      const root = UI.createRoot();
      function App(): ReactElement {
        useSyncExternalStore(subscribeQuery, () => query.snapshot);
        const state = useSyncExternalStore(subscribeDialog, () => dialog.snapshot);
        return (
          <UI.Box>
            <UI.Button id="palette-invoker" label="open palette" />
            {state.open && (
              <UI.CommandPalette
                id="react-palette"
                columns={source === "authored" ? 20 : undefined}
                open
                queryController={query}
                dialogController={dialog}
                invokerId="palette-invoker"
                {...(source === "registry"
                  ? { commandRegistry: registry }
                  : source === "inspection"
                    ? { inspection: registry.inspect() }
                    : {})}
                items={[
                  { id: "settings", label: "Settings", commandId: "project.settings" },
                  ...(source === "authored"
                    ? [{ id: "profiles", label: "Profiles", commandId: "project.profiles" }]
                    : []),
                ]}
                onSelect={select}
                onAction={async (context) => {
                  await action(context);
                  if (context.commandId === "command-palette.close" && !dialog.close().ok) {
                    throw new Error("palette close failed");
                  }
                }}
              />
            )}
          </UI.Box>
        );
      }
      root.render(
        <StrictMode>
          <App />
        </StrictMode>,
      );
      const renderer = testRender(reactRootFrameSource(root), {
        viewport: { columns: source === "authored" ? 20 : 80, rows: 16 },
        actionRegistry: root.actionRegistry,
      });
      try {
        const queryId = renderer.screen.getByRole("textbox", { name: "command search" }).nodeId;
        expect(renderer.screen.queryFocused()).toBe(queryId);
        await expect(renderer.user.type("Profiles")).resolves.toMatchObject({
          ok: true,
          value: { handled: true },
        });
        root.flush();
        await expect(renderer.user.idle()).resolves.toMatchObject({ ok: true });
        expect(query.snapshot.value).toBe("Profiles");
        expect(renderer.screen.getByRole("textbox", { name: "command search" }).nodeId).toBe(
          queryId,
        );
        expect(renderer.screen.queryByRole("listitem", { name: "Settings" })).toBeNull();
        expect(renderer.screen.queryByRole("option", { name: "Settings" })).toBeNull();
        const target = renderer.screen.getByRole("listitem", { name: "Profiles" });
        await expect(renderer.user.keyboard("Tab")).resolves.toMatchObject({ ok: true });
        await expect(renderer.user.keyboard("Enter")).resolves.toMatchObject({ ok: true });
        expect(select).toHaveBeenCalledExactlyOnceWith(
          source === "authored" ? "profiles" : "project.profiles",
          expect.objectContaining({
            commandId: "project.profiles",
            nodeId: target.nodeId,
            inputRoute: "keyboard",
          }),
        );
        select.mockClear();
        action.mockClear();
        await expect(renderer.user.clickTarget(target)).resolves.toMatchObject({ ok: true });
        expect(select).toHaveBeenCalledExactlyOnceWith(
          source === "authored" ? "profiles" : "project.profiles",
          expect.objectContaining({
            commandId: "project.profiles",
            nodeId: target.nodeId,
            inputRoute: "pointer",
          }),
        );
        expect(action).toHaveBeenCalledTimes(1);
        await expect(renderer.user.type("ignored")).resolves.toMatchObject({
          ok: true,
          value: { handled: false },
        });
        expect(query.snapshot.value).toBe("Profiles");
        await expect(renderer.user.keyboard("Escape")).resolves.toMatchObject({ ok: true });
        root.flush();
        await expect(renderer.user.idle()).resolves.toMatchObject({ ok: true });
        expect(renderer.screen.queryByRole("dialog", { name: "command palette" })).toBeNull();
        expect(renderer.screen.queryFocused()).toBe(
          renderer.screen.getByRole("button", { name: "open palette" }).nodeId,
        );
        await expect(renderer.user.type("stale")).resolves.toMatchObject({
          ok: true,
          value: { handled: false },
        });
        expect(query.snapshot.value).toBe("Profiles");
      } finally {
        expect(renderer.dispose().ok).toBe(true);
        root.unmount();
      }
    },
  );
});
