import { createHostedApp } from "sytui/_internal/host";
import { createNativeStateSource, nativeScreen } from "./pty-native-source.ts";
import { Panel, Stack, Text } from "sytui/ui";

// Drives one rich scene through phases the parent counts graphics for:
// unchanged repaints, a move, and one changed surface. Markers are written
// after each phase is idle so the parent can attribute graphics bytes.
const source = createNativeStateSource({
  initialState: { shifted: false, bannerEnd: "#0ea5e9" },
  render: (current) =>
    Stack({
      direction: "column",
      gap: 1,
      className: "p-1",
      children: [
        ...(current.shifted ? [Text({ text: "shifted" })] : []),
        Panel({
          id: "card",
          label: "card",
          className: "rounded-xl shadow-lg bg-surface p-1",
          children: [Text({ text: "card" })],
        }),
        Panel({
          id: "banner",
          label: "banner",
          className: "rounded-2xl p-1",
          style: {
            paint: {
              gradient: {
                stops: [
                  { position: 0, color: "#4338ca" },
                  { position: 10_000, color: current.bannerEnd },
                ],
              },
            },
          },
          children: [Text({ text: "banner" })],
        }),
      ],
    }),
});
const app = createHostedApp({ element: nativeScreen(source) });
const running = app.run();
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const marker = (name) => process.stdout.write(`\u001b]9;sytui-phase:${name}\u0007`);
const update = async (next) => {
  source.updateState((current) => ({ ...current, ...next }));
  await sleep(300);
  await app.whenIdle();
};

// Let the graphics proof land and its repaint finish.
await sleep(2_000);
await app.whenIdle();
marker("unchanged");
await app.invalidate();
await app.invalidate();
await app.whenIdle();
marker("moved");
await update({ shifted: true });
marker("changed");
await update({ bannerEnd: "#22c55e" });
marker("end");
await running;
