# Style a screen with utilities

After creating an app with the [checkout bootstrap](index.md#install-from-this-checkout),
replace `src/main.tsx` with this sample and run `npm start` from the app directory:

Use the React JSX configuration from
[Build your first app](first-app.md#project-jsx-configuration).

```tsx
import { createReactApp } from "sytui";
import { Panel, Text } from "@sytui/react";

const app = createReactApp({
  element: (
    <Panel className="col gap-1 p-1 bg-surface border-border" label="status">
      <Text className="fg-accent bold" text="ready" />
      <Text className="fg-muted" text="connected" />
    </Panel>
  ),
});
try {
  await app.run();
} finally {
  await app.close();
}
```

`className` accepts SyTUI's bounded terminal utility vocabulary; it does not
create a DOM or promise browser CSS. Start with layout utilities such as `col`,
`gap-1`, and `p-1`, then use semantic paint tokens such as `surface`,
`accent`, and `muted`. For the exact utility and variant vocabulary, see the
[compatibility reference](../reference/tailwind-compatibility.md). For theme
tokens, use the [themes and utilities guide](../guides/themes-utilities.md);
for an existing stylesheet, use the [Tailwind/CSS migration guide](../guides/tailwind-css-migration.md).

For terminal capability and no-color behavior, see the
[style-environment contract](../concepts/terminal-model.md#style-environment-and-no-color-negotiation).
For pointer, focus, pressed, and disabled cues, see the
[keyboard, pointer, and responsive recipe](../guides/keyboard-pointer-responsive.md).

## Explore the showcase

For prerequisites, run commands, and responsive visual targets, use the
[showcase run guide](../guides/showcase.md).

Next: [Test behavior before the terminal](testing.md).
