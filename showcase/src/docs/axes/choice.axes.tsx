import {
  Badge,
  Checkbox,
  CheckboxGroup,
  Label,
  Link,
  Radio,
  RadioGroup,
  Switch,
  ToggleButton,
  ToggleButtonGroup,
  type CheckboxRenderProps,
  type CheckboxGroupRenderProps,
  type LinkRenderProps,
  type RadioGroupRenderProps,
  type SwitchRenderProps,
  type ToggleButtonRenderProps,
} from "@synthryn/sytui";
import { axesOf, every, flagsOf, statesOf } from "../shared/axes.ts";

const held = {
  isHovered: "Hover",
  isPressed: "Pressed",
  isFocusVisible: "Focus",
  isFocused: { omit: "Focus by pointer looks like the default state." },
} as const;

const tab = (live: boolean): { excludeFromTabOrder: boolean } => ({ excludeFromTabOrder: !live });

export const checkboxAxes = axesOf({
  rows: [
    { id: "off", label: "Unchecked" },
    { id: "isSelected", label: "Checked" },
    { id: "isIndeterminate", label: "Mixed" },
  ],
  rowName: "Value",
  states: statesOf<CheckboxRenderProps>()({
    ...held,
    isDisabled: "Disabled",
    isReadOnly: "Read-only",
    isInvalid: "Invalid",
    isRequired: "Required",
    isSelected: { omit: "A row of the grid." },
    isIndeterminate: { omit: "A row of the grid." },
  }),
  cell: 16,
  draw: (row, _size, props, live) => (
    <Checkbox
      {...tab(live)}
      {...props}
      {...(row === "isSelected" ? { isSelected: true } : {})}
      {...(row === "isIndeterminate" ? { isIndeterminate: true } : {})}
    >
      Email
    </Checkbox>
  ),
  code: (row, _size, props) =>
    `<Checkbox${row === "off" ? "" : ` ${row}`}${flagsOf(props)}>Email</Checkbox>`,
});

export const checkboxGroupAxes = axesOf({
  states: statesOf<CheckboxGroupRenderProps>()({
    isDisabled: "Disabled",
    isReadOnly: "Read-only",
    isInvalid: "Invalid",
    isRequired: "Required",
    isFocusWithin: { omit: "Each checkbox shows its own focus." },
  }),
  cell: 18,
  draw: (_row, _size, props) => (
    <CheckboxGroup aria-label="Alerts" defaultValue={["mail"]} {...props}>
      <Label>Alerts</Label>
      <Checkbox value="mail">Email</Checkbox>
      <Checkbox value="sms">SMS</Checkbox>
    </CheckboxGroup>
  ),
  code: (_row, _size, props) =>
    `<CheckboxGroup${flagsOf(props)}><Checkbox value="mail">Email</Checkbox></CheckboxGroup>`,
});

export const switchAxes = axesOf({
  rowName: "Value",
  rows: [
    { id: "off", label: "Off" },
    { id: "isSelected", label: "On" },
  ],
  states: statesOf<SwitchRenderProps>()({
    ...held,
    isDisabled: "Disabled",
    isReadOnly: "Read-only",
    isInvalid: "Invalid",
    isSelected: { omit: "A row of the grid." },
  }),
  cell: 14,
  draw: (row, _size, props, live) => (
    <Switch {...tab(live)} {...props} {...(row === "isSelected" ? { isSelected: true } : {})}>
      Wi-Fi
    </Switch>
  ),
  code: (row, _size, props) =>
    `<Switch${row === "off" ? "" : " isSelected"}${flagsOf(props)}>Wi-Fi</Switch>`,
});

const radioStates = statesOf<RadioGroupRenderProps>()({
  isDisabled: "Disabled",
  isReadOnly: "Read-only",
  isInvalid: "Invalid",
  isRequired: "Required",
  isFocusWithin: { omit: "Each radio shows its own focus." },
});

export const radioGroupAxes = axesOf({
  rowName: "Orientation",
  rows: every<"horizontal" | "vertical">()({ horizontal: "Horizontal", vertical: "Vertical" }),
  states: radioStates,
  cell: 24,
  draw: (row, _size, props) => (
    <RadioGroup
      aria-label="Plan"
      defaultValue="free"
      orientation={row === "horizontal" ? "horizontal" : "vertical"}
      {...props}
    >
      <Radio value="free">Free</Radio>
      <Radio value="pro">Pro</Radio>
    </RadioGroup>
  ),
  code: (row, _size, props) =>
    `<RadioGroup orientation="${row}"${flagsOf(props)}><Radio value="free">Free</Radio></RadioGroup>`,
});

export const toggleButtonAxes = axesOf({
  rowName: "Value",
  rows: [
    { id: "off", label: "Off" },
    { id: "isSelected", label: "Selected" },
  ],
  states: statesOf<ToggleButtonRenderProps>()({
    ...held,
    isDisabled: "Disabled",
    isSelected: { omit: "A row of the grid." },
  }),
  cell: 12,
  draw: (row, _size, props, live) => (
    <ToggleButton {...tab(live)} {...props} {...(row === "isSelected" ? { isSelected: true } : {})}>
      Bold
    </ToggleButton>
  ),
  code: (row, _size, props) =>
    `<ToggleButton${row === "off" ? "" : " isSelected"}${flagsOf(props)}>Bold</ToggleButton>`,
});

export const toggleButtonGroupAxes = axesOf({
  rowName: "Selection",
  rows: every<"single" | "multiple">()({ single: "Single", multiple: "Multiple" }),
  sizes: [{ id: "default", label: "Default" }],
  states: [
    ...statesOf<{ isDisabled: boolean }>()({ isDisabled: "Disabled" }),
    { id: "vertical", label: "Vertical", kind: "prop", props: { orientation: "vertical" } },
  ],
  cell: 24,
  draw: (row, _size, props) => (
    <ToggleButtonGroup
      aria-label="Style"
      selectionMode={row === "multiple" ? "multiple" : "single"}
      defaultSelectedKeys={["bold"]}
      {...props}
    >
      <ToggleButton id="bold">Bold</ToggleButton>
      <ToggleButton id="italic">Italic</ToggleButton>
    </ToggleButtonGroup>
  ),
  code: (row, _size, props) =>
    `<ToggleButtonGroup selectionMode="${row}"${flagsOf(props)}><ToggleButton id="bold">Bold</ToggleButton></ToggleButtonGroup>`,
});

export const linkAxes = axesOf({
  states: statesOf<LinkRenderProps>()({
    ...held,
    isDisabled: "Disabled",
    isCurrent: { omit: "Breadcrumbs show the current link." },
  }),
  cell: 12,
  draw: (_row, _size, props, live) => (
    <Link {...tab(live)} {...props}>
      Docs
    </Link>
  ),
  code: (_row, _size, props) => `<Link${flagsOf(props)}>Docs</Link>`,
});

const badgeVariants = every<"default" | "secondary" | "destructive" | "outline">()({
  default: "Default",
  secondary: "Secondary",
  destructive: "Destructive",
  outline: "Outline",
});
const badgeVariant = (row: string): "default" | "secondary" | "destructive" | "outline" =>
  row === "secondary" || row === "destructive" || row === "outline" ? row : "default";

export const badgeAxes = axesOf({
  rows: badgeVariants,
  cell: 16,
  draw: (row) => <Badge variant={badgeVariant(row)}>New</Badge>,
  code: (row) => `<Badge variant="${row}">New</Badge>`,
});
