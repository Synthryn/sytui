import {
  Autocomplete,
  Button,
  CommandPalette,
  Dialog,
  DialogTrigger,
  Form,
  Heading,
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
} from "@synthryn/sytui";
import { useState, type ReactElement, type ReactNode } from "react";
import { axesOf, every, flagsOf, REST, PRESS_TO_OPEN, type OpenProps } from "../shared/axes.ts";

// Overlays are drawn as their triggers: a grid of open layers would cover itself.
const dialog = (title: string): ReactElement => (
  <Dialog>
    <Heading slot="title">{title}</Heading>
    <Button slot="close">Close</Button>
  </Dialog>
);
const opener = (live: boolean, label: string): ReactElement => (
  <Button excludeFromTabOrder={!live}>{label}</Button>
);
const trigger = (live: boolean, open: OpenProps, layer: ReactNode): ReactElement => (
  <DialogTrigger {...open}>
    {opener(live, "Open")}
    {layer}
  </DialogTrigger>
);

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
  draw: (row, _size, _props, live, open) =>
    trigger(live, open, <Modal {...dismissProps(row)}>{dialog("Modal")}</Modal>),
  code: (row) => `<Modal ${row === "modal" ? "" : row}>…</Modal>`,
});

export const dialogAxes = axesOf({
  gridless: true,
  omitted: PRESS_TO_OPEN,
  opens: true,
  rowName: "Role",
  rows: every<"dialog" | "alertdialog">()({ dialog: "Dialog", alertdialog: "Alert dialog" }),
  cell: 16,
  draw: (row, _size, _props, live, open) =>
    trigger(
      live,
      open,
      <Modal>
        <Dialog role={row === "alertdialog" ? "alertdialog" : "dialog"}>
          <Heading slot="title">Delete the file?</Heading>
          <Button slot="close">Close</Button>
        </Dialog>
      </Modal>,
    ),
  code: (row) => `<Dialog role="${row}">…</Dialog>`,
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
  draw: (row, _size, props, live, open) =>
    trigger(
      live,
      open,
      <Sheet
        side={sideOf(row)}
        isDismissable
        isKeyboardDismissDisabled={props.isKeyboardDismissDisabled === true}
      >
        {dialog("Sheet")}
      </Sheet>,
    ),
  code: (row) => `<Sheet side="${row}">…</Sheet>`,
});

const placements = [
  { id: "top", label: "Top" },
  { id: "bottom", label: "Bottom" },
  { id: "bottom start", label: "Bottom start" },
  { id: "left", label: "Left" },
  { id: "right", label: "Right" },
];

export const popoverAxes = axesOf({
  gridless: true,
  omitted: PRESS_TO_OPEN,
  opens: true,
  rowName: "Placement",
  rows: [
    ...placements,
    { id: "isNonModal", label: "Non-modal" },
    { id: "isKeyboardDismissDisabled", label: "Esc switched off" },
  ],
  cell: 16,
  draw: (row, _size, _props, live, open) =>
    trigger(
      live,
      open,
      <Popover
        placement={placements.some((place) => place.id === row) ? row : "bottom"}
        isNonModal={row === "isNonModal"}
        isKeyboardDismissDisabled={row === "isKeyboardDismissDisabled"}
      >
        <span className="px-1">Beside the trigger</span>
      </Popover>,
    ),
  code: (row) =>
    placements.some((place) => place.id === row)
      ? `<Popover placement="${row}">…</Popover>`
      : `<Popover ${row}>…</Popover>`,
});

export const tooltipAxes = axesOf({
  gridless: true,
  omitted: PRESS_TO_OPEN,
  opens: true,
  rowName: "Placement",
  rows: placements,
  states: [
    REST,
    { id: "isDisabled", label: "Disabled", kind: "prop", props: { isDisabled: true } },
  ],
  cell: 16,
  draw: (row, _size, props, live, open) => (
    <TooltipTrigger delay={0} {...props} {...open}>
      {opener(live, "Hint")}
      <Tooltip placement={row}>Writes the file</Tooltip>
    </TooltipTrigger>
  ),
  code: (row, _size, props) =>
    `<TooltipTrigger${flagsOf(props)}><Tooltip placement="${row}">…</Tooltip></TooltipTrigger>`,
});

function Palette({ row, live }: { readonly row: string; readonly live: boolean }): ReactElement {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button excludeFromTabOrder={!live} onPress={() => setOpen(true)}>
        Open
      </Button>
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
  draw: (row, _size, _props, live) => <Palette row={row} live={live} />,
  code: (row) => `<CommandPalette isDismissable={${row === "isDismissable"}} />`,
});

export const autocompleteAxes = axesOf({
  rowName: "Input",
  rows: [
    { id: "empty", label: "Empty" },
    { id: "typed", label: "Filtering" },
  ],
  cell: 24,
  draw: (row, _size, _props, live) => (
    <Autocomplete defaultInputValue={row === "typed" ? "co" : ""}>
      <SearchField aria-label="Commands">
        <Input excludeFromTabOrder={!live} />
      </SearchField>
      <Menu aria-label="Commands">
        <MenuItem id="cut">Cut</MenuItem>
        <MenuItem id="copy">Copy</MenuItem>
      </Menu>
    </Autocomplete>
  ),
  code: (row) =>
    `<Autocomplete defaultInputValue="${row === "typed" ? "co" : ""}">…</Autocomplete>`,
});

interface Note {
  readonly title: string;
}

function Toasts({ row, live }: { readonly row: string; readonly live: boolean }): ReactElement {
  const [queue] = useState(() => new ToastQueue<Note>({ maxVisibleToasts: 3 }));
  return (
    <>
      <Button
        excludeFromTabOrder={!live}
        onPress={() => void queue.add({ title: row }, row === "timeout" ? { timeout: 5000 } : {})}
      >
        Show
      </Button>
      <ToastRegion<Note> queue={queue}>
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
  rowName: "Lifetime",
  rows: [
    { id: "stays", label: "Until closed" },
    { id: "timeout", label: "Five seconds" },
  ],
  cell: 16,
  draw: (row, _size, _props, live) => <Toasts row={row} live={live} />,
  code: (row) => (row === "timeout" ? "queue.add(note, { timeout: 5000 })" : "queue.add(note)"),
});

export const formAxes = axesOf({
  states: [
    REST,
    { id: "isInvalid", label: "Rejected by the server", kind: "prop", props: { isInvalid: true } },
  ],
  cell: 28,
  draw: (_row, _size, props, live) => (
    <Form validationErrors={props.isInvalid === true ? { email: "Already taken" } : {}}>
      <TextField name="email" defaultValue="ada@example.com">
        <Label>Email</Label>
        <Input excludeFromTabOrder={!live} />
      </TextField>
      <Button type="submit" size="small" excludeFromTabOrder={!live}>
        Join
      </Button>
    </Form>
  ),
  code: (_row, _size, props) =>
    props.isInvalid === true
      ? '<Form validationErrors={{ email: "Already taken" }}>…</Form>'
      : "<Form>…</Form>",
});

export const menuTriggerAxes = axesOf({
  omitted: PRESS_TO_OPEN,
  opens: true,
  cell: 16,
  draw: (_row, _size, _props, live, open) => (
    <MenuTrigger {...open}>
      {opener(live, "Actions")}
      <Popover>
        <Menu aria-label="Actions">
          <MenuItem id="rename">Rename</MenuItem>
          <MenuItem id="delete">Delete</MenuItem>
        </Menu>
      </Popover>
    </MenuTrigger>
  ),
  code: () => "<MenuTrigger>…</MenuTrigger>",
});
