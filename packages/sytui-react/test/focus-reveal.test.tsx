import { EventEmitter } from "node:events";
import { useEffect, type ReactElement } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { Button, createRoot, ScrollArea, useFocusRequest } from "@sytui/react";
import { createSourceApp } from "../../sytui/src/host-app.ts";
import { reactRootFrameSource } from "../../sytui/src/react-root-source.ts";

afterEach(() => {
  vi.unstubAllEnvs();
});

const FIRST_ID = 101n;
const COUNT = 12;

function terminal() {
  const input = Object.assign(new EventEmitter(), {
    isTTY: false,
    pause: (): void => undefined,
    resume: (): void => undefined,
  });
  const writes: string[] = [];
  const output = Object.assign(new EventEmitter(), {
    isTTY: false,
    columns: 40,
    rows: 12,
    write: (bytes: Uint8Array | string): boolean => {
      writes.push(typeof bytes === "string" ? bytes : Buffer.from(bytes).toString("utf8"));
      return true;
    },
  });
  return { input, output, writes };
}

function Application({ target }: { readonly target: bigint | null }): ReactElement {
  const requestFocus = useFocusRequest();
  useEffect(() => {
    if (target !== null) requestFocus(target);
  }, [requestFocus, target]);
  return (
    <ScrollArea id={10n} className="h-3">
      {Array.from({ length: COUNT }, (_, index) => (
        <Button
          key={index}
          id={FIRST_ID + BigInt(index)}
          label={`row-${String(index).padStart(2, "0")}`}
          onAction={() => undefined}
        />
      ))}
    </ScrollArea>
  );
}

it("scrolls a ScrollArea so a focus request's target is visible", async () => {
  vi.stubEnv("TERM", "xterm-256color");
  vi.stubEnv("NO_COLOR", "");
  const { input, output, writes } = terminal();
  const root = createRoot();
  root.render(<Application target={null} />);
  const app = createSourceApp({
    source: reactRootFrameSource(root),
    actions: root.actionRegistry,
    advanced: { input, output, rawMode: false, interrupts: { enabled: false } },
  });
  try {
    await app.start();
    await app.whenIdle();
    const initial = writes.join("");
    expect(initial).toContain("row-00");
    expect(initial).not.toContain("row-11");

    writes.length = 0;
    root.render(<Application target={FIRST_ID + BigInt(COUNT - 1)} />);
    root.flush();
    await app.whenIdle();
    expect(app.interaction.snapshot.focusedNodeId).toBe(FIRST_ID + BigInt(COUNT - 1));
    expect(writes.join("")).toContain("row-11");
  } finally {
    await app.close();
    root.unmount();
  }
});
