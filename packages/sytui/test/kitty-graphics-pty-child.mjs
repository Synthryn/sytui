import { createHostedApp } from "sytui/_internal/host";
import { createNativeStateSource, nativeScreen } from "./pty-native-source.ts";
import { Panel, Stack, Text } from "sytui/ui";

// A rounded, shadowed card and a gradient banner: rich paint that only the
// Kitty backend can show, and that cells render as solid surfaces.
const app = createHostedApp({
  element: nativeScreen(
    createNativeStateSource({
      initialState: null,
      render: () =>
        Stack({
          direction: "column",
          gap: 1,
          className: "p-1",
          children: [
            Text({ text: "kitty-qualification" }),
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
                      { position: 10_000, color: "#0ea5e9" },
                    ],
                  },
                },
              },
              children: [Text({ text: "banner" })],
            }),
          ],
        }),
    }),
  ),
});
await app.start();
process.stdout.write("\u001b]9;sytui-phase:ready\u0007");
await app.run();
