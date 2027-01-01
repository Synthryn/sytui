# Components

Import each from `@synthryn/sytui`. Props, keys, states and an example of one: `node_modules/@synthryn/sytui/docs/components/<name>.md`.

- [Actions](#actions) · [Text and numbers](#text-and-numbers) · [Choices](#choices) · [Lists and tables](#lists-and-tables) · [Dates](#dates) · [Colours](#colours)
- [Navigation](#navigation) · [Layout](#layout) · [Overlays](#overlays) · [Status](#status) · [Content and media](#content-and-media) · [App and helpers](#app-and-helpers)
- [Sizes and variants](#sizes-and-variants) · [Put together](#put-together) · [Hooks and functions](#hooks-and-functions)

## Actions

| Component                                                          | Use                                                                   |
| ------------------------------------------------------------------ | --------------------------------------------------------------------- |
| `Button`                                                           | Does something. `isPending` while it works, `type="submit"` in a form |
| `ToggleButton`, `ToggleButtonGroup`                                | Stays on or off; in a group one or several are on                     |
| `Link`                                                             | Goes somewhere. With `href` and no `onPress` it opens the address     |
| `Toolbar`                                                          | Controls in a row, with arrow keys and one `size` for all             |
| `MenuTrigger`, `Menu`, `MenuItem`, `MenuSection`, `SubmenuTrigger` | Actions of one thing behind a button; a section has a `Header`        |
| `ContextMenuTrigger`                                               | The same menu on a right click or Shift+F10                           |

## Text and numbers

| Component                  | Use                                                                                                    |
| -------------------------- | ------------------------------------------------------------------------------------------------------ |
| `Form`                     | Groups fields. Enter submits; an invalid field stops it; `validationErrors` takes errors from a server |
| `TextField`                | One line of text: `Label`, `Input`, a description and `FieldError` inside. `type="password"` hides it  |
| `Input`, `TextArea`        | The box to type in, one line or several. Goes in a field, which holds the value                        |
| `Label`, `FieldError`      | Name and error text of the field around them                                                           |
| `SearchField`              | A query. Escape clears it                                                                              |
| `NumberField`              | A number with limits, steps and the format of the locale                                               |
| `TokenField`, `TokenInput` | Several short values as removable tokens, such as recipients                                           |
| `ComboBox`                 | Typing filters a list of suggestions                                                                   |
| `Autocomplete`             | A field that filters a `ListBox` or `Menu` standing beside it                                          |
| `Group`                    | One box around an `Input` and its buttons or icon                                                      |

## Choices

| Component                                              | Use                                                      |
| ------------------------------------------------------ | -------------------------------------------------------- |
| `Checkbox`, `CheckboxGroup`                            | A consent, or several of a few                           |
| `Switch`                                               | A setting that takes effect at once                      |
| `RadioGroup`, `Radio`                                  | One of two to five, all visible                          |
| `Select`, `SelectValue`                                | One of many behind a button                              |
| `Slider`, `SliderTrack`, `SliderThumb`, `SliderOutput` | A value or a range where the exact number matters little |
| `TagGroup`, `TagList`, `Tag`                           | Labels to select or remove                               |

## Lists and tables

| Component                                                    | Use                                                                                 |
| ------------------------------------------------------------ | ----------------------------------------------------------------------------------- |
| `ListBox`, `ListBoxItem`, `ListBoxSection`                   | Pick from a list of plain rows                                                      |
| `GridList`, `GridListItem`                                   | The same when rows hold buttons or checkboxes                                       |
| `Table`, `TableHeader`, `Column`, `TableBody`, `Row`, `Cell` | Rows with columns, sorting and selection. One `Column` has `isRowHeader`            |
| `ColumnResizer`                                              | A handle in a `Column` to change its width                                          |
| `Tree`, `TreeItem`, `TreeItemContent`                        | Rows inside rows, such as files                                                     |
| `VirtualFeed`                                                | A chat, a log or a stream: rows of any height, and it follows the newest            |
| `Virtualizer`, `ListLayout`, `TableLayout`, `VirtualRows`    | Mounts only the visible rows of a long `ListBox` or `Table` with rows of one height |
| `Collection`, `Header`                                       | Dynamic items beside fixed ones; the title of a section                             |
| `DropIndicator`                                              | The mark where a dragged row will land                                              |

## Dates

| Component                                                                                      | Use                                             |
| ---------------------------------------------------------------------------------------------- | ----------------------------------------------- |
| `DateField`, `TimeField`, `DateInput`, `DateSegment`                                           | Type a date or time part by part                |
| `DatePicker`, `DateRangePicker`                                                                | Type it or pick it from a calendar              |
| `Calendar`, `RangeCalendar`                                                                    | A month that stays visible, for a day or a span |
| `CalendarGrid`, `CalendarGridHeader`, `CalendarHeaderCell`, `CalendarGridBody`, `CalendarCell` | The parts of both calendars                     |

## Colours

| Component                                                   | Use                                      |
| ----------------------------------------------------------- | ---------------------------------------- |
| `ColorPicker`                                               | Shares one colour among the parts below  |
| `ColorArea`, `ColorSlider`, `ColorThumb`                    | Change it with the pointer or arrow keys |
| `ColorField`                                                | Type it                                  |
| `ColorSwatch`, `ColorSwatchPicker`, `ColorSwatchPickerItem` | Show one; choose from a few              |

## Navigation

| Component                                                                                                                  | Use                                                        |
| -------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| `Tabs`, `TabList`, `Tab`, `TabPanel`                                                                                       | A few views in one place. Only the chosen panel is mounted |
| `SidebarProvider`, `Sidebar`, `SidebarInset`, `SidebarTrigger`                                                             | Navigation beside the content, which can fold away         |
| `SidebarHeader`, `SidebarContent`, `SidebarGroup`, `SidebarGroupLabel`, `SidebarItem`, `SidebarSeparator`, `SidebarFooter` | The parts of a sidebar                                     |
| `Breadcrumbs`, `Breadcrumb`                                                                                                | The way to the current place                               |
| `Pagination`                                                                                                               | Pages of a long result                                     |
| `CommandPalette`                                                                                                           | Search over all actions, files or sessions of the app      |

## Layout

| Component                                                                         | Use                                   |
| --------------------------------------------------------------------------------- | ------------------------------------- |
| `Card`, `CardHeader`, `CardTitle`, `CardDescription`, `CardContent`, `CardFooter` | One subject on a raised surface       |
| `ScrollPanel`                                                                     | A scrolling column with a bar to drag |
| `ResizablePanelGroup`, `ResizablePanel`, `ResizableHandle`                        | Panes with a movable edge             |
| `Disclosure`, `DisclosurePanel`, `DisclosureGroup`                                | A part that opens and closes          |
| `Separator`                                                                       | A line between groups                 |
| `Scrollback`                                                                      | Finished lines above a split footer   |

## Overlays

| Component                                           | Use                                                   |
| --------------------------------------------------- | ----------------------------------------------------- |
| `DialogTrigger`, `Modal`, `Dialog`                  | A question or form that blocks the rest               |
| `DialogHeader`, `DialogDescription`, `DialogFooter` | The parts of a dialog, beside `Heading slot="title"`  |
| `ModalOverlay`                                      | The layer behind a `Modal`, when you need to style it |
| `Sheet`                                             | A panel from one edge, for details or settings        |
| `Popover`, `OverlayArrow`                           | A small panel beside its trigger                      |
| `TooltipTrigger`, `Tooltip`                         | One short hint on hover or focus                      |
| `HoverCardTrigger`, `HoverCard`                     | A preview of what a link or button leads to           |

## Status

| Component                                                                                      | Use                                                       |
| ---------------------------------------------------------------------------------------------- | --------------------------------------------------------- |
| `Badge`                                                                                        | A status word. It cannot be pressed                       |
| `Chip`                                                                                         | A small mark to press or remove, such as a filter         |
| `Notice`, `NoticeTitle`, `NoticeDescription`                                                   | A message that stays in the page                          |
| `ToastRegion`, `Toast`, `ToastContent`, `ToastQueue`                                           | A message that goes away by itself                        |
| `EmptyState`, `EmptyStateIcon`, `EmptyStateTitle`, `EmptyStateDescription`, `EmptyStateAction` | What stands where a list is empty                         |
| `Spinner`, `Skeleton`                                                                          | Work of unknown length; the place of content that loads   |
| `ProgressBar`, `Meter`, `BarTrack`                                                             | How far a task is; how full something is; the bar of both |
| `ErrorBoundary`                                                                                | Keeps an error in one part of the screen                  |

## Content and media

| Component                                                        | Use                                                          |
| ---------------------------------------------------------------- | ------------------------------------------------------------ |
| `Text`, `Heading`, `Keyboard`                                    | Text with a role; `Text slot="description"` explains a field |
| `Icon`                                                           | A bundled picture sign, also where the font has none         |
| `Markdown`, `MarkdownStream`                                     | Markdown, also while it streams in                           |
| `CodeBlock`, `DiffView`                                          | Code with colours; a patch or two texts compared             |
| `Chart`                                                          | Bars, lines or areas                                         |
| `Canvas`, `Image`                                                | Shapes of your own; a PNG or JPEG                            |
| `TerminalSurface`, `TerminalSurfaceController`                   | Another terminal program in a box                            |
| `SelectionIndicator`, `SharedElementTransition`, `SharedElement` | A mark or an element that glides to its new place            |

## App and helpers

| Name               | Use                                                   |
| ------------------ | ----------------------------------------------------- |
| `ThemeProvider`    | Other tokens or another mode for a part of the screen |
| `I18nProvider`     | The language and formats of a part                    |
| `FocusScope`       | Keeps Tab inside a panel of your own                  |
| `Provider`         | Several contexts at once                              |
| `SytuiAppError`    | The error an app fails with                           |
| `Key`, `Selection` | Types of an item's `id` and of a selection            |

## Sizes and variants

Without the prop a control takes `default`. A `Toolbar`, `Group` or `TabList` passes its size on. For a text field the size is on the `Input` or the `Group`.

| Prop            | Values                                                                              | Components                                                                                                                   |
| --------------- | ----------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `size`          | `small`, `default`, `large`, `icon`                                                 | `Button`, `ToggleButton`, `SidebarItem`, `SidebarTrigger`, `TagGroup`                                                        |
| `size`          | `small`, `default`, `large`                                                         | `Input`, `TextArea`, `Group`, `Select`, `DateInput`, `TokenInput`, `Toolbar`, `TabList`, `Table`, `Pagination`               |
| `variant`       | `primary`, `secondary`, `destructive`, `quiet`                                      | `Button`, `SidebarTrigger`                                                                                                   |
| `variant`       | `default`, `secondary`, `destructive`, `outline`                                    | `Badge`                                                                                                                      |
| `tone`          | `neutral`, `info`, `success`, `warning`, `destructive`                              | `Notice`                                                                                                                     |
| `side`          | `left`, `right`, `top`, `bottom`                                                    | `Sheet`                                                                                                                      |
| `side`          | `left`, `right`                                                                     | `Sidebar`                                                                                                                    |
| `collapsible`   | `offcanvas`, `icon`, `none`                                                         | `Sidebar`                                                                                                                    |
| `placement`     | `top start`, `top center`, `top end`, `bottom start`, `bottom center`, `bottom end` | `ToastRegion`                                                                                                                |
| `mode`          | `unified`, `split`                                                                  | `DiffView`                                                                                                                   |
| `mode`          | `text`, `blocks`, `sextants`, `braille`, `table`, `rows`                            | `Chart`                                                                                                                      |
| `mode`          | `dark`, `light`                                                                     | `ThemeProvider`                                                                                                              |
| `orientation`   | `horizontal`, `vertical`                                                            | `Separator`, `ResizablePanelGroup`, `ToggleButtonGroup`, `Toolbar`, `Slider`, `RadioGroup`, `ListBox`, `Tabs`, `ColorSlider` |
| `selectionMode` | `none`, `single`, `multiple`                                                        | `ListBox`, `GridList`, `Menu`, `TagGroup`, `Table`, `Tree`                                                                   |
| `selectionMode` | `single`, `multiple`                                                                | `ToggleButtonGroup`                                                                                                          |

`small` is one row. `default` is two rows with Kitty graphics and three in cells, `large` is three. `icon` is as high as `default` and holds one glyph, so it needs an `aria-label`.

## Put together

A choice, a menu and a question before something is deleted:

```tsx
import {
  Button,
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTrigger,
  Heading,
  Icon,
  Label,
  ListBox,
  ListBoxItem,
  Menu,
  MenuItem,
  MenuTrigger,
  Modal,
  Popover,
  Select,
  SelectValue,
} from "@synthryn/sytui";

export function ProjectActions({ remove }: { readonly remove: () => void }) {
  return (
    <div className="flex flex-col gap-1 w-[40ch]">
      <Select defaultSelectedKey="dark">
        <Label>Theme</Label>
        <Button>
          <SelectValue />
          <Icon name="chevron-down" />
        </Button>
        <Popover>
          <ListBox>
            <ListBoxItem id="dark">Dark</ListBoxItem>
            <ListBoxItem id="light">Light</ListBoxItem>
          </ListBox>
        </Popover>
      </Select>
      <div className="flex flex-row gap-[1ch]">
        <MenuTrigger>
          <Button variant="secondary">Export</Button>
          <Popover>
            <Menu aria-label="Export" onAction={(format) => console.log(format)}>
              <MenuItem id="json">JSON</MenuItem>
              <MenuItem id="csv">CSV</MenuItem>
            </Menu>
          </Popover>
        </MenuTrigger>
        <DialogTrigger>
          <Button variant="destructive">Delete</Button>
          <Modal>
            <Dialog>
              <DialogHeader>
                <Heading slot="title">Delete this project?</Heading>
                <DialogDescription>It cannot be restored.</DialogDescription>
              </DialogHeader>
              <DialogFooter>
                <Button slot="close" variant="secondary" autoFocus>
                  Cancel
                </Button>
                <Button slot="close" variant="destructive" onPress={remove}>
                  Delete
                </Button>
              </DialogFooter>
            </Dialog>
          </Modal>
        </DialogTrigger>
      </div>
    </div>
  );
}
```

A list that loads, can be empty and grows while you read it:

```tsx
import {
  EmptyState,
  EmptyStateDescription,
  EmptyStateTitle,
  Notice,
  NoticeTitle,
  Spinner,
  VirtualFeed,
} from "@synthryn/sytui";

interface Line {
  readonly id: number;
  readonly text: string;
}

export function Log({
  lines,
  error,
}: {
  readonly lines: readonly Line[] | undefined;
  readonly error?: string;
}) {
  if (error !== undefined)
    return (
      <Notice tone="destructive">
        <NoticeTitle>{error}</NoticeTitle>
      </Notice>
    );
  if (lines === undefined) return <Spinner aria-label="Loading the log" />;
  if (lines.length === 0)
    return (
      <EmptyState>
        <EmptyStateTitle>No lines yet</EmptyStateTitle>
        <EmptyStateDescription>They appear when the server writes one.</EmptyStateDescription>
      </EmptyState>
    );
  return (
    <VirtualFeed
      aria-label="Log"
      className="flex-1 min-h-0"
      items={lines}
      getKey={(line) => line.id}
      estimatedItemHeight={1}
      renderItem={(line) => <span className="block">{line.text}</span>}
    />
  );
}
```

Whole apps to copy are in `node_modules/@synthryn/sytui/examples/`: `chat`, `logs` and `settings`. `docs/guides/worked-apps.md` has a to-do list and a dashboard.

## Hooks and functions

| Name                                           | Use                                                                              |
| ---------------------------------------------- | -------------------------------------------------------------------------------- |
| `useApp()`                                     | `exit`, `suspend`, `withTerminal`, `clearScrollback` and more of the running app |
| `useAction()`, `compileKeymap()`               | The handler of a command; a keymap checked before the start                      |
| `useKeyboard()`                                | Key handlers for an element of your own                                          |
| `useFocusRequest()`, `useFocusManager()`       | Move focus to an `id`; to the next or previous control                           |
| `useRenderContext()`                           | `viewport`, the size of the terminal in cells                                    |
| `useClipboard()`, `useNotify()`                | Copy and read; a desktop notification                                            |
| `useTerminalTitle()`, `useTerminalProgress()`  | The title and the progress on the terminal's tab                                 |
| `useEnvironment()`, `useCapabilities()`        | What terminal it is and what it can do                                           |
| `useTerminalColors()`, `componentThemeCss()`   | The terminal's own colours; a theme from a few tokens                            |
| `useSidebar()`, `useScrollPanelWidth()`        | Open state of the sidebar; free width in a `ScrollPanel`                         |
| `useFilter()`, `useLocale()`, `defineLocale()` | Search that follows the language; the language; words of your own                |
| `useDragAndDrop()`                             | Drag rows in a list, table or tree                                               |
| `cn()`, `variants()`                           | Join classes, where the later one wins; class sets by name                       |
| `terminalSafe()`                               | Cleans foreign text before you print it yourself                                 |
