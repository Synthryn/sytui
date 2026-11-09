// Page glyphs have no raster surface; an opaque dialog must still erase them.
import { run } from "sytui";
import { Dialog, Stack, Text } from "sytui/ui";
import { createNativeScreen } from "./native-screen.mjs";

const screen = createNativeScreen({
  initialState: null,
  view: () =>
    Stack({
      direction: "column",
      children: [
        Text({ text: Array.from({ length: 24 }, () => "X".repeat(80)).join("\n") }),
        Dialog({
          label: "DIALOG",
          open: true,
          layer: "modal",
          columns: 40,
          placementColumn: 20,
          placementRow: 6,
          title: Text({ text: "DIALOG" }),
          children: Text({ text: "body" }),
        }),
      ],
    }),
});

await run(screen.element, { actions: {} }).waitUntilExit();
