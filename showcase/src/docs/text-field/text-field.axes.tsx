import type { ReactElement, ReactNode } from "react";
import {
  Button,
  ComboBox,
  Group,
  Icon,
  Input,
  Label,
  ListBox,
  ListBoxItem,
  NumberField,
  Popover,
  SearchField,
  Select,
  SelectValue,
  Text,
  TextField,
  type FieldSize,
  type InputRenderProps,
} from "@synthryn/sytui";
import {
  every,
  statesOf,
  type AxisValue,
  type Specimen,
  type StateAxes,
  type OpenProps,
  type StateProps,
  type StateValue,
} from "../shared/axes.ts";
import { useLook } from "../../chrome.tsx";

type Kind = "text" | "search" | "number" | "select" | "combo";

const kinds = every<Kind>()({
  text: "Text",
  search: "Search",
  number: "Number",
  select: "Select",
  combo: "Combo box",
});

const sizes = every<FieldSize>()({
  small: "Small",
  default: "Default",
  large: "Large",
  icon: { omit: "A field has text and so no square form." },
});

const FILLED: StateValue = { id: "filled", label: "Filled", kind: "rest", props: {} };

const FIELD_FLAGS = statesOf<InputRenderProps>()({
  isHovered: "Hover",
  isFocusVisible: "Focus",
  isReadOnly: "Read-only",
  isInvalid: "Invalid",
  isDisabled: "Disabled",
  isFocused: { omit: "A focused field always shows its focus." },
  isRequired: { omit: "Only the label shows it." },
});
const [EMPTY, ...REST] = FIELD_FLAGS;
const fieldStates: readonly StateValue[] = [
  ...(EMPTY === undefined ? [] : [{ ...EMPTY, id: "empty", label: "Empty" }]),
  FILLED,
  ...REST,
];

const PRESSED: StateValue = {
  id: "isPressed",
  label: "Pressed",
  kind: "held",
  props: { "data-pressed": "true" },
};

const kindOf = (row: string): Kind =>
  row === "search" || row === "number" || row === "select" || row === "combo" ? row : "text";
const sizeOf = (size: string): FieldSize =>
  size === "small" || size === "large" ? size : "default";

/**
 * A field draws its focus from the real one (`focus:`, `focus-within:`), which one field at a time
 * can have. These are the same classes without the condition.
 */
function useHeld(size: FieldSize, props: StateProps): string {
  const { pixels } = useLook();
  if (props["data-hovered"] === "true")
    return pixels
      ? "bg-hover"
      : `bg-hover text-foreground ${size === "small" ? "" : "border-hover"}`;
  if (props["data-focus-visible"] !== "true") return "";
  if (pixels) return "inset-ring-2 inset-ring-ring";
  return size === "small" ? "bg-ring text-ring-foreground underline" : "border-ring";
}

const WORDS = {
  text: { value: "Ada Moreno", hint: "Your name", label: "Display name" },
  search: { value: "table", hint: "Search", label: "Component" },
  number: { value: "24", hint: "0", label: "Quantity" },
  select: { value: "Medium", hint: "Choose", label: "Priority" },
  combo: { value: "Rome", hint: "City", label: "Nearest office" },
} as const;

const LEVELS = ["Low", "Medium", "High", "Urgent"] as const;
const CITIES = ["Lisbon", "Oslo", "Rome", "Vienna"] as const;

const options = (names: readonly string[], label: string): ReactElement => (
  <Popover>
    <ListBox aria-label={label}>
      {names.map((name) => (
        <ListBoxItem key={name} id={name}>
          {name}
        </ListBoxItem>
      ))}
    </ListBox>
  </Popover>
);

function Field(props: {
  kind: Kind;
  size: FieldSize;
  filled: boolean;
  state: StateProps;
  /** On the stage: a label and room to type; in the grid one box, off the Tab walk. */
  live?: boolean;
  /** For the one kind with a popup. */
  open?: OpenProps;
  /** What a specimen without a visible label is called. */
  name?: string;
}): ReactElement {
  const { kind, size, filled, state } = props;
  const { pixels } = useLook();
  const live = props.live === true;
  const held = useHeld(size, state);
  const { value, hint, label } = WORDS[kind];
  const width = live ? "w-[36ch]" : "w-[17ch]";
  const box = `flex flex-col ${width}`;
  const flags = {
    ...(state.isDisabled === true ? { isDisabled: true } : {}),
    ...(state.isInvalid === true ? { isInvalid: true } : {}),
    ...(live ? {} : { "aria-label": props.name ?? label }),
  };
  const readOnly = state.isReadOnly === true ? { isReadOnly: true } : {};
  const tab = { excludeFromTabOrder: !live };
  const caption: ReactNode = live ? <Label>{label}</Label> : null;
  // On cells a focused or invalid field is a bright fill: there the icon takes the field's own colour.
  const icon = (name: "search" | "chevron-down"): ReactElement => (
    <Icon name={name} className={pixels ? "text-muted-foreground" : ""} />
  );
  if (kind === "select")
    return (
      <Select
        {...flags}
        {...props.open}
        size={size}
        placeholder={hint}
        {...(filled ? { defaultSelectedKey: value } : {})}
        className={box}
      >
        {caption}
        <Button {...state} {...tab} className="w-full">
          <SelectValue />
          {icon("chevron-down")}
        </Button>
        {options(LEVELS, label)}
      </Select>
    );
  if (kind === "combo")
    return (
      <ComboBox
        {...flags}
        {...readOnly}
        {...(filled ? { defaultSelectedKey: value } : {})}
        className={box}
      >
        {caption}
        <Group size={size} className={held}>
          <Input placeholder={hint} {...tab} />
          <Button size="small" variant="quiet" excludeFromTabOrder className="px-0">
            {icon("chevron-down")}
          </Button>
        </Group>
        {options(CITIES, label)}
      </ComboBox>
    );
  if (kind === "number")
    return (
      <NumberField
        {...flags}
        {...readOnly}
        {...(filled ? { defaultValue: 24 } : {})}
        minValue={0}
        className={box}
      >
        {caption}
        <Group size={size} className={held}>
          <Input placeholder={hint} {...tab} />
          <Button slot="decrement" className="px-0">
            <Icon name="minus" />
          </Button>
          <Button slot="increment" className="px-0">
            <Icon name="plus" />
          </Button>
        </Group>
      </NumberField>
    );
  if (kind === "search")
    return (
      <SearchField {...flags} {...readOnly} defaultValue={filled ? value : ""} className={box}>
        {caption}
        <Group size={size} className={held}>
          {icon("search")}
          <Input placeholder={hint} {...tab} />
        </Group>
      </SearchField>
    );
  return (
    <TextField {...flags} {...readOnly} defaultValue={filled ? value : ""} className={box}>
      {caption}
      <Input size={size} placeholder={hint} {...tab} className={held} />
      {live ? (
        <Text slot="description" className={pixels ? "text-sm text-muted-foreground" : ""}>
          Shown next to your comments.
        </Text>
      ) : null}
    </TextField>
  );
}

const render = ({ row, size, state }: Specimen): ReactElement | null =>
  // A Select has no read-only state.
  row === "select" && state.props.isReadOnly === true ? null : (
    <Field
      kind={kindOf(row)}
      size={sizeOf(size)}
      filled={state.id !== "empty" && state.id !== "default"}
      state={state.props}
      name={`${WORDS[kindOf(row)].label}, ${size}, ${state.label.toLowerCase()}`}
    />
  );

/** One tag a line, as an editor would format it. */
const lines = (open: string, close: string, ...inside: readonly string[]): string =>
  [open, ...inside.map((line) => `  ${line}`), close].join("\n");

const CODE: Readonly<Record<Kind, (flags: string, size: string) => string>> = {
  text: (flags, size) =>
    lines(`<TextField${flags}>`, "</TextField>", "<Label>Display name</Label>", `<Input${size} />`),
  search: (flags, size) =>
    lines(
      `<SearchField${flags}>`,
      "</SearchField>",
      "<Label>Component</Label>",
      `<Group${size}><Icon name="search" /><Input /></Group>`,
    ),
  number: (flags, size) =>
    lines(
      `<NumberField${flags}>`,
      "</NumberField>",
      "<Label>Quantity</Label>",
      `<Group${size}><Input /><Button slot="decrement" /><Button slot="increment" /></Group>`,
    ),
  select: (flags, size) =>
    lines(
      `<Select${size}${flags}>`,
      "</Select>",
      "<Label>Priority</Label>",
      "<Button><SelectValue /></Button>",
      "<Popover><ListBox>…</ListBox></Popover>",
    ),
  combo: (flags, size) =>
    lines(
      `<ComboBox${flags}>`,
      "</ComboBox>",
      "<Label>Nearest office</Label>",
      `<Group${size}><Input /><Button /></Group>`,
      "<Popover><ListBox>…</ListBox></Popover>",
    ),
};

const axesFor = (rows: readonly AxisValue[], states: readonly StateValue[]): StateAxes => ({
  omitted: {
    icon: { omit: "A field has text and so no square form." },
    isOpen: { omit: "Press a field to open its popup." },
    isRequired: { omit: "Only the label shows it." },
  },
  rowName: "Field",
  rows,
  sizes,
  states,
  ...(rows.length > 1 ? { across: "rows" } : {}),
  cell: 19,
  render,
  stage: ({ row, size }, props, open) => (
    <Field key={row} kind={kindOf(row)} size={sizeOf(size)} filled state={props} open={open} live />
  ),
  code: ({ row, size }, props) =>
    CODE[kindOf(row)](
      `${props.isDisabled === true ? " isDisabled" : ""}${props.isReadOnly === true ? " isReadOnly" : ""}${props.isInvalid === true ? " isInvalid" : ""}`,
      size === "default" ? "" : ` size="${size}"`,
    ),
});

/** Every one-line field of the library in one grid: they share their heights, edges and states. */
export const fieldAxes: StateAxes = axesFor(kinds, fieldStates);

/** `Select` alone: it can be pressed, and it has no read-only state. */
export const selectAxes: StateAxes = {
  ...axesFor(
    kinds.filter((kind) => kind.id === "select"),
    fieldStates.flatMap((state) =>
      state.id === "isReadOnly" ? [] : state.id === "isHovered" ? [state, PRESSED] : [state],
    ),
  ),
  opens: true,
};
