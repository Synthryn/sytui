import {
  Autocomplete,
  Button,
  CommandPalette,
  Dialog,
  DialogTrigger,
  FieldError,
  Form,
  Heading,
  HoverCard,
  HoverCardTrigger,
  Link,
  Input,
  Menu,
  MenuItem,
  MenuTrigger,
  Modal,
  Popover,
  SearchField,
  Sheet,
  Toast,
  ToastContent,
  ToastQueue,
  ToastRegion,
  Text,
  Tooltip,
  TooltipTrigger,
  TextField,
  Label,
  type ToastPlacement,
} from "@synthryn/sytui";
import { useState, type ReactElement, type ReactNode } from "react";
import {
  axesOf,
  every,
  flagsOf,
  REST,
  PRESS_TO_OPEN,
  type OpenProps,
  type StateValue,
} from "../shared/axes.ts";

// A grid holds the layers that leave the page alone open: it passes no `open`, so a specimen holds
// itself open, beside a trigger in a cell with room for it. A modal layer covers the whole screen.
const dialog = (title: string): ReactElement => (
  <Dialog>
    <Heading slot="title">{title}</Heading>
    <Button slot="close">Close</Button>
  </Dialog>
);
const trigger = (open: OpenProps, layer: ReactNode): ReactElement => (
  <DialogTrigger {...open}>
    <Button>Open</Button>
    {layer}
  </DialogTrigger>
);
/** A trigger in the middle of its cell, with room for its layer on every side. */
const beside = (inside: ReactNode): ReactElement => (
  <div className="flex flex-row justify-center w-[30ch]">{inside}</div>
);
const playOnly = (id: StateValue["id"], label: string): StateValue => ({
  id,
  label,
  kind: "prop",
  playOnly: true,
  props: { [id]: true },
});

const dismissal = [
  { id: "isDismissable", label: "Closes outside" },
  { id: "modal", label: "Stays open" },
  { id: "isKeyboardDismissDisabled", label: "Esc switched off" },
];
const dismissProps = (
  row: string,
): { isDismissable: boolean; isKeyboardDismissDisabled: boolean } => ({
  isDismissable: row === "isDismissable",
  isKeyboardDismissDisabled: row === "isKeyboardDismissDisabled",
});

export const modalAxes = axesOf({
  gridless: true,
  omitted: PRESS_TO_OPEN,
  opens: true,
  rowName: "Dismissal",
  rows: dismissal,
  cell: 16,
  draw: (row, _size, _props, open) =>
    trigger(open, <Modal {...dismissProps(row)}>{dialog("Modal")}</Modal>),
  code: (row) => `<DialogTrigger>
  <Button>Open</Button>
  <Modal${row === "modal" ? "" : ` ${row}`}>
    <Dialog>
      <Heading slot="title">Modal</Heading>
      <Button slot="close">Close</Button>
    </Dialog>
  </Modal>
</DialogTrigger>`,
});

const question = (row: string): ReactElement => (
  <Dialog role={row === "alertdialog" ? "alertdialog" : "dialog"}>
    <Heading slot="title">Delete the file?</Heading>
    <Button slot="close">Close</Button>
  </Dialog>
);

export const dialogAxes = axesOf({
  omitted: PRESS_TO_OPEN,
  opens: true,
  rowName: "Role",
  rows: every<"dialog" | "alertdialog">()({ dialog: "Dialog", alertdialog: "Alert dialog" }),
  cell: 34,
  // In the grid the dialog stands in a box of its own, as it does inside a `Modal`.
  draw: (row, _size, _props, open) =>
    open.isOpen === undefined ? (
      <div className="flex flex-col w-[28ch] px-2 py-4 rounded-lg border border-border bg-background">
        {question(row)}
      </div>
    ) : (
      trigger(open, <Modal>{question(row)}</Modal>)
    ),
  code: (row) => `<Modal>
  <Dialog role="${row}">
    <Heading slot="title">Delete the file?</Heading>
    <Button slot="close">Close</Button>
  </Dialog>
</Modal>`,
});

const sides = every<"left" | "right" | "top" | "bottom">()({
  left: "Left",
  right: "Right",
  top: "Top",
  bottom: "Bottom",
});
const sideOf = (row: string): "left" | "right" | "top" | "bottom" =>
  row === "left" || row === "top" || row === "bottom" ? row : "right";

export const sheetAxes = axesOf({
  gridless: true,
  omitted: PRESS_TO_OPEN,
  opens: true,
  rowName: "Side",
  rows: sides,
  states: [
    REST,
    {
      id: "isKeyboardDismissDisabled",
      label: "Esc switched off",
      kind: "prop",
      props: { isKeyboardDismissDisabled: true },
    },
  ],
  cell: 16,
  draw: (row, _size, props, open) =>
    trigger(
      open,
      <Sheet
        side={sideOf(row)}
        isDismissable
        isKeyboardDismissDisabled={props.isKeyboardDismissDisabled === true}
      >
        {dialog("Sheet")}
      </Sheet>,
    ),
  code: (row) => `<DialogTrigger>
  <Button>Open</Button>
  <Sheet side="${row}" isDismissable>
    <Dialog>
      <Heading slot="title">Sheet</Heading>
      <Button slot="close">Close</Button>
    </Dialog>
  </Sheet>
</DialogTrigger>`,
});

const placements = [
  { id: "top", label: "Top" },
  { id: "bottom", label: "Bottom" },
  { id: "bottom start", label: "Bottom start" },
  { id: "left", label: "Left" },
  { id: "right", label: "Right" },
];

/** A popover held open in a grid lets Escape and presses through to the page. */
const inGrid = (open: OpenProps): { isNonModal?: true; isKeyboardDismissDisabled?: true } =>
  open.isOpen === undefined ? { isNonModal: true, isKeyboardDismissDisabled: true } : {};

export const popoverAxes = axesOf({
  omitted: PRESS_TO_OPEN,
  opens: true,
  rowName: "Placement",
  rows: placements,
  states: [
    REST,
    playOnly("isNonModal", "Non-modal"),
    playOnly("isKeyboardDismissDisabled", "Esc switched off"),
  ],
  across: "rows",
  cell: 34,
  tall: 8,
  draw: (row, _size, props, open) =>
    beside(
      <DialogTrigger
        isOpen={open.isOpen ?? true}
        {...(open.onOpenChange ? { onOpenChange: open.onOpenChange } : {})}
      >
        <Button>Open</Button>
        <Popover
          placement={row}
          shouldFlip={false}
          {...(props.isNonModal === true ? { isNonModal: true } : {})}
          {...(props.isKeyboardDismissDisabled === true ? { isKeyboardDismissDisabled: true } : {})}
          {...inGrid(open)}
        >
          <span className="px-1">Popover</span>
        </Popover>
      </DialogTrigger>,
    ),
  code: (row, _size, props) => `<DialogTrigger>
  <Button>Open</Button>
  <Popover placement="${row}"${flagsOf(props)}>
    <span>Popover</span>
  </Popover>
</DialogTrigger>`,
});

export const tooltipAxes = axesOf({
  omitted: PRESS_TO_OPEN,
  opens: true,
  rowName: "Placement",
  rows: placements,
  states: [REST, playOnly("isDisabled", "Disabled")],
  across: "rows",
  cell: 34,
  tall: 6,
  draw: (row, _size, props, open) =>
    beside(
      <TooltipTrigger
        delay={0}
        {...props}
        isOpen={open.isOpen ?? true}
        {...(open.onOpenChange ? { onOpenChange: open.onOpenChange } : {})}
      >
        <Button>Hint</Button>
        <Tooltip placement={row}>Saves</Tooltip>
      </TooltipTrigger>,
    ),
  code: (row, _size, props) => `<TooltipTrigger${flagsOf(props)}>
  <Button>Hint</Button>
  <Tooltip placement="${row}">Saves</Tooltip>
</TooltipTrigger>`,
});

export const hoverCardAxes = axesOf({
  omitted: PRESS_TO_OPEN,
  opens: true,
  rowName: "Placement",
  rows: placements,
  states: [REST, playOnly("isDisabled", "Disabled")],
  across: "rows",
  cell: 34,
  tall: 8,
  draw: (row, _size, props, open) =>
    beside(
      <HoverCardTrigger
        delay={300}
        {...props}
        isOpen={open.isOpen ?? true}
        {...(open.onOpenChange ? { onOpenChange: open.onOpenChange } : {})}
      >
        <Link>@ada</Link>
        <HoverCard aria-label="Ada Lovelace" placement={row} shouldFlip={false}>
          <span className="px-1">Profile</span>
        </HoverCard>
      </HoverCardTrigger>,
    ),
  code: (row, _size, props) => `<HoverCardTrigger${flagsOf(props)}>
  <Link>@ada</Link>
  <HoverCard aria-label="Ada Lovelace" placement="${row}">
    <span>Profile</span>
  </HoverCard>
</HoverCardTrigger>`,
});

function Palette({ row }: { readonly row: string }): ReactElement {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button onPress={() => setOpen(true)}>Open</Button>
      <CommandPalette
        isOpen={open}
        onOpenChange={setOpen}
        isDismissable={row === "isDismissable"}
        sources={[{ id: "commands", title: "Commands", items: [{ id: "new", label: "New file" }] }]}
      />
    </>
  );
}

export const commandPaletteAxes = axesOf({
  gridless: true,
  rowName: "Dismissal",
  rows: dismissal.slice(0, 2),
  cell: 16,
  draw: (row) => <Palette row={row} />,
  code: (row) => `<CommandPalette
  isOpen={open}
  onOpenChange={setOpen}
  isDismissable={${row === "isDismissable"}}
  sources={[{ id: "commands", title: "Commands", items: [{ id: "new", label: "New file" }] }]}
/>`,
});

export const autocompleteAxes = axesOf({
  rowName: "Input",
  rows: [
    { id: "empty", label: "Empty" },
    { id: "typed", label: "Filtering" },
  ],
  cell: 24,
  draw: (row) => (
    <Autocomplete defaultInputValue={row === "typed" ? "co" : ""}>
      <SearchField aria-label="Commands">
        <Input />
      </SearchField>
      <Menu aria-label="Commands">
        <MenuItem id="cut">Cut</MenuItem>
        <MenuItem id="copy">Copy</MenuItem>
      </Menu>
    </Autocomplete>
  ),
  code: (row) => `<Autocomplete defaultInputValue="${row === "typed" ? "co" : ""}">
  <SearchField aria-label="Commands">
    <Input />
  </SearchField>
  <Menu aria-label="Commands">
    <MenuItem id="cut">Cut</MenuItem>
    <MenuItem id="copy">Copy</MenuItem>
  </Menu>
</Autocomplete>`,
});

interface Note {
  readonly title: string;
}

const toastPlacements = every<ToastPlacement>()({
  "bottom end": "Bottom end",
  "bottom center": "Bottom",
  "bottom start": "Bottom start",
  "top start": "Top start",
  "top center": "Top",
  "top end": "Top end",
});
const toastPlacementOf = (row: string): ToastPlacement =>
  row === "top start" ||
  row === "top center" ||
  row === "top end" ||
  row === "bottom start" ||
  row === "bottom center"
    ? row
    : "bottom end";

function Toasts(props: { placement: ToastPlacement; timeout: boolean }): ReactElement {
  const [queue] = useState(() => new ToastQueue<Note>({ maxVisibleToasts: 3 }));
  return (
    <>
      <Button
        onPress={() => void queue.add({ title: "Saved" }, props.timeout ? { timeout: 5000 } : {})}
      >
        Show a toast
      </Button>
      <ToastRegion<Note> queue={queue} placement={props.placement}>
        {({ toast }) => (
          <Toast<Note> toast={toast}>
            <ToastContent>
              <Text slot="title">{toast.content.title}</Text>
            </ToastContent>
            <Button slot="close">×</Button>
          </Toast>
        )}
      </ToastRegion>
    </>
  );
}

export const toastAxes = axesOf({
  gridless: true,
  rowName: "Placement",
  rows: toastPlacements,
  states: [REST, playOnly("isDisabled", "Closes after five seconds")],
  cell: 16,
  draw: (row, _size, props) => (
    <Toasts placement={toastPlacementOf(row)} timeout={props.isDisabled === true} />
  ),
  code: (
    row,
    _size,
    props,
  ) => `queue.add(note${props.isDisabled === true ? ", { timeout: 5000 }" : ""});

<ToastRegion queue={queue} placement="${row}">
  {({ toast }) => (
    <Toast toast={toast}>
      <ToastContent>
        <Text slot="title">{toast.content.title}</Text>
      </ToastContent>
    </Toast>
  )}
</ToastRegion>`,
});

export const formAxes = axesOf({
  states: [
    REST,
    { id: "isInvalid", label: "Rejected by the server", kind: "prop", props: { isInvalid: true } },
  ],
  cell: 28,
  draw: (_row, _size, props) => (
    <Form validationErrors={props.isInvalid === true ? { email: "Already taken" } : {}}>
      <TextField name="email" defaultValue="ada@example.com">
        <Label>Email</Label>
        <Input />
        <FieldError />
      </TextField>
      <Button type="submit" size="small">
        Join
      </Button>
    </Form>
  ),
  code: (
    _row,
    _size,
    props,
  ) => `<Form${props.isInvalid === true ? ' validationErrors={{ email: "Already taken" }}' : ""}>
  <TextField name="email" defaultValue="ada@example.com">
    <Label>Email</Label>
    <Input />
    <FieldError />
  </TextField>
  <Button type="submit" size="small">
    Join
  </Button>
</Form>`,
});

const actions = (open: OpenProps): ReactElement => (
  <Popover {...inGrid(open)}>
    <Menu aria-label="Actions">
      <MenuItem id="rename">Rename</MenuItem>
      <MenuItem id="delete">Delete</MenuItem>
    </Menu>
  </Popover>
);

export const menuTriggerAxes = axesOf({
  omitted: PRESS_TO_OPEN,
  opens: true,
  cell: 24,
  tall: 8,
  // Held open by a `DialogTrigger` in the grid: a `MenuTrigger` moves the focus into its menu.
  draw: (_row, _size, _props, open) =>
    open.isOpen === undefined ? (
      <DialogTrigger isOpen>
        <Button>Actions</Button>
        {actions(open)}
      </DialogTrigger>
    ) : (
      <MenuTrigger {...open}>
        <Button>Actions</Button>
        {actions(open)}
      </MenuTrigger>
    ),
  code: () => `<MenuTrigger>
  <Button>Actions</Button>
  <Popover>
    <Menu aria-label="Actions">
      <MenuItem id="rename">Rename</MenuItem>
      <MenuItem id="delete">Delete</MenuItem>
    </Menu>
  </Popover>
</MenuTrigger>`,
});
