import {
  Badge,
  Checkbox,
  CheckboxGroup,
  Icon,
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
  type ControlSize,
} from "@synthryn/sytui";
import type { ReactElement } from "react";
import {
  axesOf,
  every,
  flagsOf,
  marksOf,
  statesOf,
  POINTED,
  type StateProps,
} from "../shared/axes.ts";
import { useMarkHeld } from "../shared/held.ts";

const held = {
  isHovered: "Hover",
  isPressed: "Pressed",
  isFocusVisible: "Focus",
  isFocused: { omit: "Focus by pointer looks like the default state." },
} as const;

function HeldCheckbox(props: { row: string; state: StateProps }): ReactElement {
  const selected = props.row !== "off";
  const marked = useMarkHeld(selected, props.state);
  return (
    <Checkbox
      {...props.state}
      className={marked}
      {...(props.row === "isSelected" ? { isSelected: true } : {})}
      {...(props.row === "isIndeterminate" ? { isIndeterminate: true } : {})}
    >
      Email
    </Checkbox>
  );
}

function HeldSwitch(props: { row: string; state: StateProps }): ReactElement {
  const selected = props.row === "isSelected";
  const marked = useMarkHeld(selected, props.state);
  return (
    <Switch {...props.state} className={marked} {...(selected ? { isSelected: true } : {})}>
      Wi-Fi
    </Switch>
  );
}

/** The pointer and focus are held on the radio that is not chosen. */
function HeldRadios(props: { row: string; state: StateProps }): ReactElement {
  const marked = useMarkHeld(false, props.state);
  const { isDisabled, isInvalid, isReadOnly, isRequired } = props.state;
  return (
    <RadioGroup
      aria-label="Plan"
      defaultValue="free"
      orientation={props.row === "horizontal" ? "horizontal" : "vertical"}
      {...(isDisabled === true ? { isDisabled } : {})}
      {...(isInvalid === true ? { isInvalid } : {})}
      {...(isReadOnly === true ? { isReadOnly } : {})}
      {...(isRequired === true ? { isRequired } : {})}
    >
      {isRequired === true ? <Label>Plan</Label> : null}
      <Radio value="free">Free</Radio>
      <Radio value="pro" className={marked} {...marksOf(props.state)}>
        Pro
      </Radio>
    </RadioGroup>
  );
}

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
  draw: (row, _size, props) => <HeldCheckbox row={row} state={props} />,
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
  draw: (row, _size, props) => <HeldSwitch row={row} state={props} />,
  code: (row, _size, props) =>
    `<Switch${row === "off" ? "" : " isSelected"}${flagsOf(props)}>Wi-Fi</Switch>`,
});

const radioStates = [
  ...POINTED,
  ...statesOf<RadioGroupRenderProps>()({
    isDisabled: "Disabled",
    isReadOnly: "Read-only",
    isInvalid: "Invalid",
    isRequired: "Required",
    isFocusWithin: { omit: "Each radio shows its own focus." },
  }).slice(1),
];

export const radioGroupAxes = axesOf({
  rowName: "Orientation",
  rows: every<"horizontal" | "vertical">()({ horizontal: "Horizontal", vertical: "Vertical" }),
  states: radioStates,
  cell: 30,
  draw: (row, _size, props) => <HeldRadios row={row} state={props} />,
  code: (row, _size, props) => `<RadioGroup aria-label="Plan" orientation="${row}"${flagsOf(props)}>
  <Radio value="free">Free</Radio>
  <Radio value="pro">Pro</Radio>
</RadioGroup>`,
});

const toggleSizes = every<ControlSize>()({
  small: "Small",
  default: "Default",
  large: "Large",
  icon: "Icon",
});
const toggleSizeOf = (size: string): ControlSize =>
  size === "small" || size === "large" || size === "icon" ? size : "default";

export const toggleButtonAxes = axesOf({
  rowName: "Value",
  rows: [
    { id: "off", label: "Off" },
    { id: "isSelected", label: "Selected" },
  ],
  sizes: toggleSizes,
  states: statesOf<ToggleButtonRenderProps>()({
    ...held,
    isDisabled: "Disabled",
    isSelected: { omit: "A row of the grid." },
  }),
  cell: 12,
  draw: (row, size, props) => (
    <ToggleButton
      size={toggleSizeOf(size)}
      {...(size === "icon" ? { "aria-label": "Bold" } : {})}
      {...props}
      {...(row === "isSelected" ? { isSelected: true } : {})}
    >
      {size === "icon" ? <Icon name="plus" /> : "Bold"}
    </ToggleButton>
  ),
  code: (row, size, props) => {
    const flags = `${row === "off" ? "" : " isSelected"}${flagsOf(props)}`;
    return size === "icon"
      ? `<ToggleButton size="icon" aria-label="Bold"${flags}>\n  <Icon name="plus" />\n</ToggleButton>`
      : `<ToggleButton${size === "default" ? "" : ` size="${size}"`}${flags}>Bold</ToggleButton>`;
  },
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
    `<ToggleButtonGroup aria-label="Style" selectionMode="${row}"${flagsOf(props)}>
  <ToggleButton id="bold">Bold</ToggleButton>
  <ToggleButton id="italic">Italic</ToggleButton>
</ToggleButtonGroup>`,
});

export const linkAxes = axesOf({
  states: statesOf<LinkRenderProps>()({
    ...held,
    isDisabled: "Disabled",
    isCurrent: { omit: "Breadcrumbs show the current link." },
  }),
  cell: 12,
  draw: (_row, _size, props) => <Link {...props}>Docs</Link>,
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
