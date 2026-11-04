import { createHostedApp } from "sytui/_internal/host";
import { createNativeStateSource, nativeScreen } from "./pty-native-source.ts";
import { Text } from "sytui/ui";

const app = createHostedApp({
  element: nativeScreen(
    createNativeStateSource({
      initialState: null,
      render: () => Text({ text: "selectable words on one line" }),
    }),
  ),
});
await app.run();
