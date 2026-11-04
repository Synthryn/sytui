import { createHostedApp } from "sytui/_internal/host";
import { createNativeStateSource, nativeScreen } from "./pty-native-source.ts";
import { Text } from "sytui/ui";

const app = createHostedApp({
  element: nativeScreen(
    createNativeStateSource({
      initialState: null,
      render: () => Text({ text: "clipboard-qualification" }),
    }),
  ),
});
const running = app.run();
// Write once the first frame is out, so the test can observe ordering.
while (app.snapshot.framesWritten < 1) await new Promise((resolve) => setTimeout(resolve, 10));
const receipt = await app.clipboard.write("copied");
// Report the receipt in-band after the write so the test sees both in order.
process.stdout.write(`\u001b]9;sytui-clipboard:${JSON.stringify(receipt)}\u0007`);
await running;
