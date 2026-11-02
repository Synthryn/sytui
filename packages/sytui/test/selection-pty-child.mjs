import { createApp, createAppSource } from "sytui";
import { Text } from "sytui/ui";

const app = createApp({
  source: createAppSource({
    initialState: null,
    render: () => Text({ text: "selectable words on one line" }),
  }),
});
await app.run();
