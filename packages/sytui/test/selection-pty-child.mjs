import { createReactApp } from "sytui";
import { createNativeStateSource, nativeScreen } from "./pty-native-source.ts";
import { Text } from "sytui/ui";

const app = createReactApp({
  element: nativeScreen(
    createNativeStateSource({
      initialState: null,
      render: () => Text({ text: "selectable words on one line" }),
    }),
  ),
});
await app.run();
