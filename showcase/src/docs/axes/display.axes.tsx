import {
  Button,
  Canvas,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Chart,
  CodeBlock,
  DiffView,
  Group,
  Heading,
  Icon,
  Image,
  Input,
  Keyboard,
  Markdown,
  NumberField,
  ScrollPanel,
  SelectionIndicator,
  SharedElement,
  SharedElementTransition,
  Skeleton,
  Spinner,
  TerminalSurface,
  Text,
  ToggleButton,
  ToggleButtonGroup,
  VirtualFeed,
  type FieldSize,
} from "@synthryn/sytui";
import type { ReactElement } from "react";
import { PHOTO_JPEG } from "../image/photo.ts";
import terminalSurfaceDoc from "../terminal-surface/terminal-surface.doc.tsx";
import {
  axesOf,
  every,
  propState,
  flagsOf,
  DISABLED,
  POINTED,
  REST,
  type AxisValue,
  type StateProps,
} from "../shared/axes.ts";
import { useFieldHeld } from "../shared/held.ts";

const groupSizes = every<FieldSize>()({ small: "Small", default: "Default", large: "Large" });

const [, HOVER, , FOCUS] = POINTED;

/** As the box of a field, which is where a `Group` shows its states. */
function FieldBox(props: { size: FieldSize; state: StateProps }): ReactElement {
  const held = useFieldHeld(props.size !== "small", props.state);
  const { isDisabled, isInvalid, isReadOnly } = props.state;
  return (
    <NumberField
      aria-label="Quantity"
      defaultValue={2}
      {...(isDisabled === true ? { isDisabled } : {})}
      {...(isInvalid === true ? { isInvalid } : {})}
      {...(isReadOnly === true ? { isReadOnly } : {})}
    >
      <Group size={props.size} className={`w-[18ch] ${held}`}>
        <Input />
        <Button slot="decrement" className="px-0">
          <Icon name="minus" />
        </Button>
        <Button slot="increment" className="px-0">
          <Icon name="plus" />
        </Button>
      </Group>
    </NumberField>
  );
}

export const groupAxes = axesOf({
  rowName: "Holds",
  rows: [
    { id: "field", label: "A field" },
    { id: "buttons", label: "Buttons" },
  ],
  sizes: groupSizes,
  states: [
    REST,
    ...(HOVER === undefined ? [] : [HOVER]),
    ...(FOCUS === undefined ? [] : [FOCUS]),
    DISABLED,
    propState("isInvalid", "Invalid"),
    propState("isReadOnly", "Read-only"),
  ],
  omitted: {
    isRequired: { omit: "Only the label of a field shows it." },
    isPressed: { omit: "A box of controls is not pressed; what is in it is." },
  },
  cell: 24,
  draw: (row, size, props) => {
    const at = size === "small" || size === "large" ? size : "default";
    if (row === "field") return <FieldBox size={at} state={props} />;
    // A group of buttons draws no state of its own.
    return Object.keys(props).length > 0 ? null : (
      <Group aria-label="Format" size={at}>
        <Button>Bold</Button>
        <Button>Italic</Button>
      </Group>
    );
  },
  code: (row, size, props) =>
    row === "field"
      ? `<NumberField${flagsOf(props)}>
  <Group${size === "default" ? "" : ` size="${size}"`}>
    <Input />
    <Button slot="decrement" />
    <Button slot="increment" />
  </Group>
</NumberField>`
      : `<Group aria-label="Format"${size === "default" ? "" : ` size="${size}"`}>
  <Button>Bold</Button>
  <Button>Italic</Button>
</Group>`,
});

export const iconAxes = axesOf({
  rowName: "Size",
  rows: [
    { id: "1", label: "1 row" },
    { id: "2", label: "2 rows" },
    { id: "4", label: "4 rows" },
  ],
  cell: 24,
  draw: (row) => (
    <div className="flex flex-row gap-2">
      <Icon name="check" size={Number(row)} />
      <Icon name="search" size={Number(row)} />
      <Icon name="close" size={Number(row)} />
    </div>
  ),
  code: (row) => `<Icon name="check" size={${row}} />`,
});

const LEVELS = [1, 2, 3, 4, 5, 6] as const;

export const headingAxes = axesOf({
  rowName: "Level",
  rows: LEVELS.map((level) => ({ id: String(level), label: `Level ${level}` })),
  cell: 24,
  draw: (row) => (
    <Heading level={LEVELS.find((level) => String(level) === row) ?? 1}>Release notes</Heading>
  ),
  code: (row) => `<Heading level={${row}}>Release notes</Heading>`,
});

const decorations = [
  { id: "font-bold", label: "Bold" },
  { id: "italic", label: "Italic" },
  { id: "underline", label: "Underline" },
  { id: "line-through", label: "Struck" },
  { id: "text-muted-foreground", label: "Muted" },
  { id: "text-destructive", label: "Destructive" },
];

export const textAxes = axesOf({
  rowName: "Style",
  rows: decorations,
  cell: 24,
  draw: (row) => <Text className={row}>Release notes</Text>,
  code: (row) => `<Text className="${row}">Release notes</Text>`,
});

export const keyboardAxes = axesOf({
  rowName: "Keys",
  rows: [
    { id: "Ctrl+K", label: "Chord" },
    { id: "Esc", label: "Single" },
  ],
  cell: 16,
  draw: (row) => <Keyboard>{row}</Keyboard>,
  code: (row) => `<Keyboard>${row}</Keyboard>`,
});

export const spinnerAxes = axesOf({
  cell: 16,
  draw: () => <Spinner aria-label="Loading" />,
  code: () => '<Spinner aria-label="Loading" />',
});

export const skeletonAxes = axesOf({
  rowName: "Width",
  rows: [
    { id: "8", label: "Short" },
    { id: "20", label: "Long" },
  ],
  cell: 24,
  draw: (row) => <Skeleton className={row === "8" ? "w-[8ch]" : "w-[20ch]"} />,
  code: (row) => `<Skeleton className="w-[${row}ch]" />`,
});

export const cardAxes = axesOf({
  cell: 28,
  draw: () => (
    <Card>
      <CardHeader>
        <CardTitle>Backups</CardTitle>
      </CardHeader>
      <CardContent>
        <span>Every night at 02:00</span>
      </CardContent>
    </Card>
  ),
  code: () => "<Card><CardHeader><CardTitle>Backups</CardTitle></CardHeader></Card>",
});

export const selectionIndicatorAxes = axesOf({
  rowName: "Value",
  rows: [
    { id: "off", label: "Not selected" },
    { id: "isSelected", label: "Selected" },
  ],
  cell: 16,
  draw: (row) => (
    <ToggleButtonGroup
      aria-label="Style"
      selectionMode="single"
      selectedKeys={row === "isSelected" ? ["a"] : []}
    >
      <ToggleButton id="a">
        <SelectionIndicator isSelected={row === "isSelected"} />
        Bold
      </ToggleButton>
    </ToggleButtonGroup>
  ),
  code: (row) => `<SelectionIndicator isSelected={${row === "isSelected"}} />`,
});

export const scrollPanelAxes = axesOf({
  rowName: "Content",
  rows: [
    { id: "2", label: "Fits" },
    { id: "20", label: "Overflows" },
  ],
  cell: 20,
  draw: (row) => (
    <div className="flex flex-col w-[16ch] h-[4lh]">
      <ScrollPanel>
        {Array.from({ length: Number(row) }, (_, line) => (
          <span key={line}>Line {line + 1}</span>
        ))}
      </ScrollPanel>
    </div>
  ),
  code: (row) => `<ScrollPanel>
  {Array.from({ length: ${row} }, (_, line) => (
    <span key={line}>Line {line + 1}</span>
  ))}
</ScrollPanel>`,
});

const lines = Array.from({ length: 200 }, (_, id) => ({ id, text: `Message ${id}` }));

export const virtualFeedAxes = axesOf({
  cell: 20,
  draw: () => (
    <div className="flex flex-col w-[16ch] h-[4lh]">
      <VirtualFeed
        aria-label="Messages"
        items={lines}
        getKey={(message) => message.id}
        renderItem={(message) => <div>{message.text}</div>}
        className="flex-1"
      />
    </div>
  ),
  code: () => `<VirtualFeed
  aria-label="Messages"
  items={messages}
  getKey={(message) => message.id}
  renderItem={(message) => <div>{message.text}</div>}
/>`,
});

export const sharedElementAxes = axesOf({
  cell: 20,
  draw: () => (
    <SharedElementTransition>
      <SharedElement name="chip" id="chip" className="px-1 bg-accent">
        Shared chip
      </SharedElement>
    </SharedElementTransition>
  ),
  code: () => `<SharedElementTransition>
  <SharedElement name="chip" id="chip">
    Shared chip
  </SharedElement>
</SharedElementTransition>`,
});

const points = [3, 8, 5, 12, 9].map((value, at) => ({ id: `d${at}`, label: `${at + 1}`, value }));

const kinds = every<"line" | "bar" | "area">()({ line: "Line", bar: "Bar", area: "Area" });

export const chartAxes = axesOf({
  rowName: "Kind",
  rows: kinds,
  // Without a mode the chart takes the finest plot the terminal draws.
  sizeName: "Mode",
  sizes: every<"default" | "rows" | "blocks" | "braille" | "text" | "table">()({
    default: "Auto",
    rows: "Rows",
    blocks: "Blocks",
    braille: "Braille",
    text: "Text",
    table: "Table",
  }).map((mode): AxisValue =>
    // With pixels these draw the plot `Auto` draws.
    mode.id === "blocks" || mode.id === "braille" || mode.id === "text"
      ? { ...mode, cellsOnly: true }
      : mode,
  ),
  cell: 36,
  draw: (row, size) => (
    <Chart
      aria-label={`${row} chart`}
      {...(size === "rows" ||
      size === "blocks" ||
      size === "braille" ||
      size === "text" ||
      size === "table"
        ? { mode: size }
        : {})}
      series={[
        {
          id: "s",
          label: "Visits",
          kind: row === "bar" || row === "area" ? row : "line",
          points,
        },
      ]}
    />
  ),
  code: (row, size) => `<Chart
  aria-label="Visits"${size === "default" ? "" : `\n  mode="${size}"`}
  series={[{ id: "visits", label: "Visits", kind: "${row}", points }]}
/>`,
});

export const codeBlockAxes = axesOf({
  rowName: "Extras",
  rows: [
    { id: "plain", label: "Plain" },
    { id: "lineNumbers", label: "Line numbers" },
    { id: "highlightLines", label: "Marked line" },
  ],
  cell: 36,
  draw: (row) => (
    <CodeBlock
      language="ts"
      code={"const one = 1;\nconst two = 2;"}
      lineNumbers={row !== "plain"}
      highlightLines={row === "highlightLines" ? [2] : []}
    />
  ),
  code: (row) => `<CodeBlock language="ts"${row === "plain" ? "" : ` ${row}`} />`,
});

export const diffViewAxes = axesOf({
  rowName: "Mode",
  rows: every<"unified" | "split">()({ unified: "Unified", split: "Split" }),
  cell: 80,
  across: "rows",
  draw: (row) => (
    <DiffView
      mode={row === "split" ? "split" : "unified"}
      fileName="greet.ts"
      oldText={'const name = "world";\n'}
      newText={'const name = "SyTUI";\n'}
    />
  ),
  code: (row) => `<DiffView
  mode="${row}"
  fileName="greet.ts"
  oldText={'const name = "world";\\n'}
  newText={'const name = "SyTUI";\\n'}
/>`,
});

export const markdownAxes = axesOf({
  rowName: "Block",
  rows: [
    { id: "# Title\n\n## Section", label: "Headings" },
    { id: "- [x] parse\n- [ ] ship", label: "Tasks" },
    { id: "| Name | Size |\n| --- | ---: |\n| a | 1 |", label: "Table" },
    { id: "> [!NOTE]\n> Kept as a note", label: "Alert" },
    { id: "**bold** _italic_ ~~struck~~ `code`", label: "Inline" },
    { id: "```ts\nconst a = 1;\n```", label: "Fence" },
  ],
  cell: 30,
  draw: (row) => <Markdown source={row} />,
  code: (row) => `<Markdown source={${JSON.stringify(row)}} />`,
});

const picture = (fit: "wide" | "small"): ReactElement => (
  <Image
    alt="A lake at dusk"
    bounds={fit === "wide" ? { columns: 24, rows: 8 } : { columns: 12, rows: 4 }}
    source={{ mimeType: "image/jpeg", data: PHOTO_JPEG, width: 960, height: 640 }}
  />
);

export const imageAxes = axesOf({
  rowName: "Bounds",
  rows: [
    { id: "small", label: "12 by 4" },
    { id: "wide", label: "24 by 8" },
  ],
  cell: 28,
  draw: (row) => picture(row === "wide" ? "wide" : "small"),
  code: (row) => `<Image
  alt="A lake at dusk"
  bounds={{ columns: ${row === "wide" ? "24, rows: 8" : "12, rows: 4"} }}
  source={{ mimeType: "image/jpeg", data, width: 960, height: 640 }}
/>`,
});

export const canvasAxes = axesOf({
  rowName: "Shape",
  rows: [
    { id: "fill", label: "Filled" },
    { id: "stroke", label: "Stroked" },
  ],
  cell: 24,
  draw: (row) => (
    <Canvas
      alt="A triangle"
      width={16}
      height={4}
      shapes={[
        row === "stroke"
          ? { path: "M 4 60 L 64 4 L 124 60 Z", stroke: "#8b5cf6", strokeWidth: 3 }
          : { path: "M 4 60 L 64 4 L 124 60 Z", fill: "#8b5cf6" },
      ]}
    />
  ),
  code: (row) => `<Canvas
  alt="A triangle"
  width={16}
  height={4}
  shapes={[{ path: "M 4 60 L 64 4 L 124 60 Z", ${row === "stroke" ? 'stroke: "#8b5cf6", strokeWidth: 3' : 'fill: "#8b5cf6"'} }]}
/>`,
});

export const terminalSurfaceAxes = axesOf({
  rowName: "Frame",
  rows: [
    { id: "shown", label: "Drawn" },
    { id: "loading", label: "Loading" },
  ],
  cell: 62,
  across: "rows",
  draw: (row) =>
    row === "loading" ? (
      <TerminalSurface label="build shell" columns={20} rows={2} />
    ) : (
      <terminalSurfaceDoc.Demo />
    ),
  code: (row) =>
    row === "loading"
      ? '<TerminalSurface label="shell" columns={20} rows={2} />'
      : '<TerminalSurface label="shell" frame={frame} />',
});
