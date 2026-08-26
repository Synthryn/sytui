/** @jsxImportSource sytui */

import {
  createApp,
  createAppSource,
  type SytuiApp,
  type SytuiInputKeyEvent,
  type UIElement,
} from "sytui";
import { Input, Panel, Text } from "sytui/ui";

interface ArrowInputProps {
  readonly value: string;
}

const ArrowInput = ({ value }: ArrowInputProps): UIElement => (
  <Panel className="col gap-1">
    <Text text="Arrow input" />
    <Input
      id={101n}
      value={value}
      placeholder="Use the arrow keys"
      style={{ interaction: { focusable: true } }}
    />
  </Panel>
);

export interface PublicConsumerApp {
  readonly app: SytuiApp<Readonly<{ readonly value: string }>>;
  readonly source: ReturnType<typeof createAppSource<Readonly<{ readonly value: string }>>>;
  readonly lastKey: () => SytuiInputKeyEvent | null;
}

export function createPublicConsumerApp(): PublicConsumerApp {
  const source = createAppSource({
    initialState: { value: "ready" },
    render: (state) => <ArrowInput value={state.value} />,
  });
  let receivedKey: SytuiInputKeyEvent | null = null;
  const app = createApp({
    source,
    interactionOptions: {
      onKey: (event) => {
        receivedKey = event;
        return event.key.startsWith("Arrow");
      },
    },
  });
  return {
    app,
    source,
    lastKey: () => receivedKey,
  };
}
