import { createHostedApp } from "sytui/_internal/host";
import { createNativeStateSource, nativeScreen } from "./pty-native-source.ts";
import { Chart, Sparkline, Stack, Text } from "sytui/ui";

// Chart and Sparkline with profile="paint": graphics terminals draw their vector
// layers, the cell route shows the author fallback and the block plot.
const app = createHostedApp({
  element: nativeScreen(
    createNativeStateSource({
      initialState: null,
      render: () =>
        Stack({
          direction: "column",
          className: "p-1",
          children: [
            Text({ text: "charts-qualification" }),
            Chart({
              label: "builds",
              columns: 20,
              height: 4,
              profile: "paint",
              cellFallback: Text({ text: "FALLCHART" }),
              series: [
                {
                  id: "builds",
                  kind: "bar",
                  points: [3, 5, 2, 8].map((value, index) => ({
                    id: `b${String(index)}`,
                    label: `b${String(index)}`,
                    x: index,
                    value,
                  })),
                },
              ],
            }),
            Sparkline({
              label: "latency",
              columns: 16,
              width: 16,
              profile: "paint",
              values: [1, 4, 2, 6, 3, 8, 5, 9],
            }),
          ],
        }),
    }),
  ),
});
await app.start();
process.stdout.write("\u001b]9;sytui-phase:ready\u0007");
await app.run();
