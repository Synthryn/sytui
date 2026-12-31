# Public names

Every name an entry point of the package exports, generated from the source by
`scripts/docs/reference.mjs`. These are the public API (see
[Support and stability](stability.md#compatibility)); anything not listed here is internal.

## @synthryn/sytui

| Name | Kind | What it is |
| --- | --- | --- |
| `AppControls` | type | What a component may ask of the application that runs it. |
| `AppRenderContext` | type |  |
| `AppServices` | type | The running application as `run` hands it to the root; `useApp`, `useClipboard` and `useCapabilities` read it. |
| `AppTailwindOptions` | type | The `tailwind` option of an app: the compiler's options and the page reset. |
| `Autocomplete` | function | A text input that filters a collection beside it and drives it with a virtual focus: put a `SearchField` (or `TextField` or `Input`) and a `ListBox` or `Menu` inside. |
| `AutocompleteProps` | type |  |
| `Badge` | function | A short status word. |
| `BadgeProps` | type |  |
| `BarTrack` | function | The track and fill of the enclosing gauge, drawn cell-accurately. |
| `BarTrackProps` | type |  |
| `Breadcrumb` | value | One step of a `Breadcrumbs` trail, usually holding a `Link`. |
| `BreadcrumbProps` | type |  |
| `BreadcrumbRenderProps` | type |  |
| `Breadcrumbs` | function | The trail to the current page: static `Breadcrumb`s, or `items` with a function child. |
| `BreadcrumbsProps` | type |  |
| `BreadcrumbsRenderProps` | type |  |
| `Button` | function | A pressable control: Enter, Space and a mouse click press it. |
| `ButtonContext` | value | Slot context of `Button`: a parent (a dialog, a field) provides props to the buttons below it. |
| `ButtonProps` | type |  |
| `ButtonRenderProps` | type |  |
| `ButtonSize` | type | `small`, `default`, `large` or `icon`: the same heights as every other control. |
| `CODE_BLOCK_CLASSES` | value |  |
| `CODE_BLOCK_DEFAULTS` | value |  |
| `COMMAND_PALETTE_CLASSES` | value |  |
| `COMMAND_PALETTE_DEFAULTS` | value |  |
| `COMPONENT_TOKENS` | value |  |
| `Calendar` | function | A month of days to pick one from: `Calendar` > `Button slot="previous"`, `Heading`, `Button slot="next"` and `CalendarGrid` > `CalendarGridHeader` + `CalendarGridBody`. |
| `CalendarCell` | function | One day: a `gridcell` named by the full date. |
| `CalendarCellProps` | type |  |
| `CalendarCellRenderProps` | type |  |
| `CalendarContext` | value | Slot context of `Calendar`: a date picker's popover provides the props of its calendar. |
| `CalendarGrid` | function | The days of the month at `offset`: a `grid` named by the calendar's label and the month, with the RAC keys (arrows move days or weeks, PageUp/PageDown months, Shift+Page years, Home/End the week). |
| `CalendarGridBody` | function | The weeks of the month: one `row` per week, `children` called per date. |
| `CalendarGridBodyProps` | type |  |
| `CalendarGridHeader` | function | The row of weekday names; `children` is called once per weekday. |
| `CalendarGridHeaderProps` | type |  |
| `CalendarGridProps` | type |  |
| `CalendarHeaderCell` | function | One weekday name; named by the full weekday. |
| `CalendarHeaderCellProps` | type |  |
| `CalendarProps` | type |  |
| `CalendarRenderProps` | type |  |
| `CalendarStateContext` | value | The state of the nearest `Calendar`, for parts that read more than the grid parts give. |
| `Canvas` | function | Declarative vector canvas: a graphics terminal draws the shapes, every other route draws `cellFallback`, or without one the shapes in block glyphs. |
| `CanvasProps` | type |  |
| `CanvasShape` | type |  |
| `Card` | value | A raised surface for one subject: `CardHeader`, `CardContent` and `CardFooter` inside, one free row between them. |
| `CardContent` | value |  |
| `CardDescription` | value |  |
| `CardFooter` | value | Actions at the end, like a dialog's. |
| `CardHeader` | value |  |
| `CardProps` | type |  |
| `CardTitle` | value |  |
| `Cell` | value | Describes a cell for the `Table` to render; never mounted itself. |
| `CellProps` | type |  |
| `CellRenderProps` | type |  |
| `CellSurface` | type |  |
| `CellSurfaceFrame` | type |  |
| `Chart` | function | A chart of bars, lines or areas. |
| `ChartCellMode` | type |  |
| `ChartMode` | type | `"rows"` is one text row per point; the others draw a plot (`"table"` as text only). |
| `ChartModel` | type |  |
| `ChartPointInput` | type | A point input accepts either the chart-native `value` name or a `y` alias. |
| `ChartProps` | type |  |
| `ChartRenderProps` | type |  |
| `ChartSeriesInput` | type | One series, `{ id, points }`; bars unless `kind` (or `type`) says `"line"` or `"area"`. |
| `Checkbox` | function | A box that is on, off or mixed; Space toggles it, a click toggles it. |
| `CheckboxContext` | value |  |
| `CheckboxGroup` | function | Owns the selection of the `Checkbox`es inside it. |
| `CheckboxGroupContext` | value |  |
| `CheckboxGroupProps` | type |  |
| `CheckboxGroupRenderProps` | type |  |
| `CheckboxGroupStateContext` | value | The state of the enclosing `CheckboxGroup`, which owns the selection of its checkboxes. |
| `CheckboxProps` | type |  |
| `CheckboxRenderProps` | type |  |
| `ChildrenProp` | type |  |
| `Chip` | function | A compact labelled mark, one row high: a filter, an attachment, a picked value. |
| `ChipProps` | type |  |
| `ChipRenderProps` | type |  |
| `ClassNameProp` | type |  |
| `CodeBlock` | function | Source code with syntax highlighting done by the native engine, one element per line. |
| `CodeBlockClasses` | type | The classes of every element a `CodeBlock` draws; each is replaceable through `classes`. |
| `CodeBlockContext` | value | Slot context of `CodeBlock`: a parent supplies the props of the blocks below it. |
| `CodeBlockDefaults` | type | Every default of `CodeBlock`; a prop, when given, replaces the value of the same name. |
| `CodeBlockLineSelector` | type | A line or an inclusive range of lines, numbered from 1 as the gutter shows them. |
| `CodeBlockProps` | type |  |
| `CodeBlockRange` | type | The window of a large input a block draws; the owner of a scrolling view supplies it. |
| `CodeCopyState` | type |  |
| `Collection` | value | RAC `<Collection items>`: a fragment-like wrapper that lets a collection (or a section after its `Header`) hold dynamic items next to static ones. |
| `CollectionProps` | type | Props of `Collection`: `items` with a render function, or static children. |
| `ColorArea` | function | Two channels of a colour on a plane: the horizontal axis is one channel, the vertical axis another, and the third is held. |
| `ColorAreaContext` | value |  |
| `ColorAreaProps` | type |  |
| `ColorAreaRenderProps` | type |  |
| `ColorAreaStateContext` | value |  |
| `ColorField` | function | A text field for a colour: `ColorField` > `Label` + `Input` + `Text slot="description"` + `FieldError`. |
| `ColorFieldContext` | value |  |
| `ColorFieldProps` | type |  |
| `ColorFieldRenderProps` | type |  |
| `ColorPicker` | function | Shares one colour among the colour parts below it: `ColorArea`, `ColorSlider`, `ColorField`, `ColorSwatch` and `ColorSwatchPicker` show it and change it, so any of them can be dropped in without wiring. |
| `ColorPickerProps` | type |  |
| `ColorPickerStateContext` | value |  |
| `ColorSlider` | function | One channel of a colour on a track painted with that channel's gradient. |
| `ColorSliderContext` | value |  |
| `ColorSliderProps` | type |  |
| `ColorSliderRenderProps` | type |  |
| `ColorSliderStateContext` | value | The state of the nearest `ColorSlider`; `ColorThumb` reads it. |
| `ColorSwatch` | function | A block of one colour. |
| `ColorSwatchContext` | value |  |
| `ColorSwatchPicker` | function | A single choice among colour swatches: a `listbox` of `ColorSwatchPickerItem`s. |
| `ColorSwatchPickerContext` | value |  |
| `ColorSwatchPickerItem` | function | One choice: an `option` showing its colour, a dot while it is picked and a ring of the focus colour around it while it has keyboard focus. |
| `ColorSwatchPickerItemProps` | type |  |
| `ColorSwatchPickerItemRenderProps` | type |  |
| `ColorSwatchPickerProps` | type |  |
| `ColorSwatchPickerRenderProps` | type |  |
| `ColorSwatchProps` | type |  |
| `ColorSwatchRenderProps` | type |  |
| `ColorThumb` | function | The handle of a colour picked on a `ColorSlider` track or a `ColorArea`: one cell filled with the colour under it. |
| `ColorThumbProps` | type |  |
| `ColorThumbRenderProps` | type |  |
| `Column` | value | Describes a column (with `title`, a group of columns) for the `Table` to render; never mounted. |
| `ColumnProps` | type |  |
| `ColumnRenderProps` | type |  |
| `ColumnResizer` | function | The handle at the end of a column header: drag it to resize the column. |
| `ColumnResizerProps` | type |  |
| `ColumnResizerRenderProps` | type |  |
| `ColumnSize` | type | A width in terminal cells (a number, or its text), a percentage of the table (`"25%"`), or a share of the free space (`"2fr"`). |
| `ColumnStaticSize` | type |  |
| `ComboBox` | function | A labelled text input with a popup list of suggestions: compose `Label`, a `Group` holding an `Input` and a `Button`, `Text slot="description"`, `FieldError` and a `Popover` holding a `ListBox` (a literal element: the combo box builds its items from it, so give it `items`, `children` or both). |
| `ComboBoxContext` | value |  |
| `ComboBoxOpenTrigger` | type | What opened the popup: focus, typing, or the button / arrow keys. |
| `ComboBoxProps` | type |  |
| `ComboBoxRenderProps` | type |  |
| `ComboBoxStateContext` | value | The state of the enclosing `ComboBox`: the input value, the open popup and the chosen key. |
| `ComboBoxValue` | type | What `validate` receives: the text in the input and the chosen key. |
| `CommandPalette` | function | A modal search over commands, files, sessions or anything else you can list. |
| `CommandPaletteClasses` | type | The classes of every element a `CommandPalette` draws; each is replaceable through `classes`. |
| `CommandPaletteDefaults` | type | Every default of `CommandPalette`; a prop, when given, replaces the value of the same name. |
| `CommandPaletteItem` | type | One command, file, session or any other result the palette can run. |
| `CommandPaletteItems` | type |  |
| `CommandPaletteProps` | type |  |
| `CommandPaletteSource` | type | A set of results: a list the palette ranks, or a function the palette asks on each query. |
| `ComponentToken` | type |  |
| `ContextMenuTrigger` | function | Opens a `Menu` for an element: at the pointer on a secondary press, and at the focused element on Shift+F10 or the Menu key. |
| `ContextMenuTriggerProps` | type |  |
| `ContextValue` | type |  |
| `ControlSize` | type | The size of a control, by name. |
| `ControlSizeContext` | value | The size a parent gives the controls in it (`Toolbar`, `Group`); a control's own `size` wins. |
| `DEFAULT_COMPONENT_THEME` | value |  |
| `DEFAULT_FOOTER_HEIGHT` | value |  |
| `DEFAULT_RESOURCE_PROFILE` | value |  |
| `DEFAULT_SLOT` | value | The `slot` value a component without a `slot` prop reads; a context that names slots adds `[DEFAULT_SLOT]` to allow the bare component. |
| `DEFAULT_STYLE_CONTRAST_RATIO` | value |  |
| `DIFF_VIEW_CLASSES` | value |  |
| `DIFF_VIEW_DEFAULTS` | value |  |
| `DataAttributes` | type |  |
| `DateField` | function | A date (and optionally time) typed in segments: `DateField` > `Label`, `DateInput`, `Text slot="description"` and `FieldError`. |
| `DateFieldContext` | value | Slot context of `DateField`: a date picker provides the props of its field. |
| `DateFieldProps` | type |  |
| `DateFieldRenderProps` | type |  |
| `DateFieldStateContext` | value | The state of the nearest `DateField` or `TimeField`: what `DateInput` and `DateSegment` read. |
| `DateInput` | function | The row of segments of a `DateField`, `TimeField`, `DatePicker` or `DateRangePicker`: `children` is called once per segment, in the order the locale writes them (reversed on screen in a right-to-left locale). |
| `DateInputContext` | value |  |
| `DateInputProps` | type |  |
| `DateInputRenderProps` | type |  |
| `DatePicker` | function | A date (and optionally time) typed in segments or chosen from a calendar popover: `DatePicker` > `Label`, `Group` > `DateInput` + `Button`, `Text slot="description"`, `FieldError` and `Popover` > `Dialog` > `Calendar`. |
| `DatePickerContext` | value |  |
| `DatePickerProps` | type |  |
| `DatePickerRenderProps` | type |  |
| `DatePickerStateContext` | value | The state of the nearest `DatePicker`, for parts that read more than the contexts give. |
| `DateRangePicker` | function | A span of dates typed in two inputs or chosen from a calendar popover: `DateRangePicker` > `Label`, `Group` > `DateInput slot="start"` + a separator + `DateInput slot="end"` + `Button`, `Text slot="description"`, `FieldError` and `Popover` > `Dialog` > `RangeCalendar`. |
| `DateRangePickerContext` | value | Slot context of `DateRangePicker`. |
| `DateRangePickerProps` | type |  |
| `DateRangePickerStateContext` | value | The state of the nearest `DateRangePicker`, for parts that read more than the contexts give. |
| `DateSegment` | function | One part of a date or time: a spinbutton for the editable ones, plain text for a separator. |
| `DateSegmentProps` | type |  |
| `DateSegmentRenderProps` | type |  |
| `DetectEnvironmentOptions` | type |  |
| `Dialog` | function | The content of a modal or popover: a `dialog` named by its `Heading slot="title"` (or `aria-label`). |
| `DialogContext` | value | Slot context of `Dialog`: a trigger can supply its props. |
| `DialogDescription` | value |  |
| `DialogFooter` | value |  |
| `DialogHeader` | value |  |
| `DialogProps` | type |  |
| `DialogRenderProps` | type |  |
| `DialogTrigger` | function | Connects a trigger `Button` to the `Popover` or `Modal` beside it: the button toggles the shared open state and reports `aria-expanded`, a popover anchors to the button, a modal returns focus to it, and Escape on the button closes an open popover. |
| `DialogTriggerProps` | type |  |
| `DiffView` | function | A diff of a unified patch, or of two texts the native engine diffs, drawn one element per row. |
| `DiffViewClasses` | type | The classes of every element a `DiffView` draws; each is replaceable through `classes`. |
| `DiffViewContext` | value | Slot context of `DiffView`: a parent supplies the props of the views below it. |
| `DiffViewDefaults` | type | Every default of `DiffView`; a prop, when given, replaces the value of the same name. |
| `DiffViewProps` | type |  |
| `DiffViewRange` | type | The window of a large diff a view draws, counted in rows after unchanged runs fold. |
| `DirectFocusOptions` | type |  |
| `DirectHandle` | type | What `ref.current` holds for a direct host element. |
| `DirectInputCutEvent` | type | The event `onInputCut` receives when an input could not take all of an insertion or a paste. |
| `DirectKeyEvent` | type | The event `onKeyDown`/`onKeyUp` (and their `Capture` variants) receive. |
| `DirectLayoutEvent` | type | What `onLayoutChange` receives: the element's placement and scroll state after an accepted commit changed any of them. |
| `DirectModifierKeys` | type | The modifier booleans of a DOM event. |
| `DirectPasteEvent` | type | The event the focused element's `onPaste` receives, with the whole pasted text. |
| `DirectPointerEvent` | type | The event `onPointerDown/Move/Up/Cancel`, `onDoubleClick`, `onContextMenu` and `onAuxClick` receive. |
| `DirectRect` | type | A rectangle in terminal cells: the top-left corner and the size. |
| `DirectScrollEvent` | type | What `onScroll` receives: a wheel or key gesture moved the element. |
| `DirectScrollInsets` | type | Cells kept clear on each side of the revealed element (rows above and below, columns beside it); a number sets all four. |
| `DirectScrollIntoViewOptions` | type | How `DirectHandle.scrollIntoView` aligns the element, as `Element.scrollIntoView` does. |
| `DirectScrollPosition` | type | A place or a distance in a scroll container, in cells; an axis left out does not move. |
| `DirectScrollToOptions` | type | How `DirectHandle.scrollTo` gets there. |
| `DirectStateEvent` | type | The event `onHoverStart`/`onHoverEnd`/`onFocus`/`onBlur` receive; `onFocusWithin`/`onBlurWithin` get the same shape with the descendant (or the element itself) that gained or lost focus as `target`. |
| `DirectWheelEvent` | type | What `onWheel` receives: a wheel report over the element. |
| `Direction` | type |  |
| `Disclosure` | function | A heading with content that expands and collapses: a `Button slot="trigger"` toggles the `DisclosurePanel`. |
| `DisclosureGroup` | function | A stack of `Disclosure`s that open together or one at a time (`allowsMultipleExpanded`). |
| `DisclosureGroupProps` | type |  |
| `DisclosureGroupRenderProps` | type |  |
| `DisclosureGroupStateContext` | value | The expansion state a `Disclosure` inside a `DisclosureGroup` reads and writes by its `id`. |
| `DisclosurePanel` | function | The content a `Disclosure` shows while expanded; collapsed, it is not mounted. |
| `DisclosurePanelContext` | value |  |
| `DisclosurePanelProps` | type |  |
| `DisclosurePanelRenderProps` | type |  |
| `DisclosureProps` | type |  |
| `DisclosureRenderProps` | type |  |
| `DragAndDropHooks` | type | What `useDragAndDrop` returns for the `dragAndDropHooks` prop of `ListBox`, `GridList`, `Tree` and `Table`. |
| `DragAndDropOptions` | type |  |
| `DragEndEvent` | type |  |
| `DragItem` | type | What one dragged item carries: its data by type (`{ "text/plain": "Apple" }`). |
| `DrawnRoute` | type | How the engine lays out the next frame: for `pixels`, for `cells`, or still `expected` from what the terminal is, before the first frame while the start questions are out. |
| `DropIndicator` | function | The mark of a drop position: a thin line between two items, or for the `root` target (the collection itself) a "Drop here" label that `children` replace. |
| `DropIndicatorProps` | type |  |
| `DropIndicatorRenderProps` | type |  |
| `DropInsertEvent` | type |  |
| `DropItemEvent` | type |  |
| `DropPosition` | type |  |
| `DropReorderEvent` | type |  |
| `DropRootEvent` | type |  |
| `DropTarget` | type |  |
| `EmptyState` | value | What stands where there is nothing to list: an icon, a title, a description and what to do next, centred. |
| `EmptyStateAction` | value | The buttons or links, one free row below the text. |
| `EmptyStateDescription` | value |  |
| `EmptyStateIcon` | function | `Icon` in the muted colour. |
| `EmptyStateTitle` | value |  |
| `ErrorBoundary` | class | Contains a failure to its subtree: a render, effect or element error draws `fallback` there and the rest of the app stays. |
| `ErrorBoundaryProps` | type |  |
| `ExternalOutputMode` | type |  |
| `FIELD_ERROR_CLASS_NAME` | value |  |
| `FieldContext` | value |  |
| `FieldContextValue` | type |  |
| `FieldError` | function | The error of an invalid field: a polite live `status` that describes the control. |
| `FieldErrorContext` | value |  |
| `FieldErrorContextValue` | type | What a field publishes about its validation; `FieldError` renders while `isInvalid`. |
| `FieldErrorProps` | type |  |
| `FieldErrorRenderProps` | type |  |
| `FieldResult` | type |  |
| `FieldSize` | type | The size names every control takes; see `control.ts`. |
| `FieldSlot` | type |  |
| `Filter` | type | Locale-aware string matching (RAC `useFilter`): `string` has `substring` at its start, end or anywhere. |
| `FocusManager` | type |  |
| `FocusManagerOptions` | type |  |
| `FocusRingResult` | type |  |
| `FocusScope` | function | Renders one host element for the walkers to start from; lay it out with `className`/`style`. |
| `FocusScopeProps` | type |  |
| `FocusableProps` | type |  |
| `Form` | function | Groups fields. |
| `FormContext` | value |  |
| `FormInvalidEvent` | type | What `onInvalid` receives when a `"native"` form blocks a submit: every invalid field. |
| `FormProps` | type |  |
| `FormRenderProps` | type |  |
| `FormResetEvent` | type |  |
| `FormStateContext` | value |  |
| `FormStateValue` | type | What fields read from their `Form` (`useContext(FormStateContext)`); also how a control outside a field triggers submit/reset. |
| `FormSubmitEvent` | type |  |
| `FormValue` | type | One field's entry in the data of a submit. |
| `GROUP_CLASS_NAME` | value |  |
| `GridList` | function | A list of rows that can hold focusable content. |
| `GridListItem` | value | One row of a `GridList`. |
| `GridListItemProps` | type |  |
| `GridListItemRenderProps` | type |  |
| `GridListProps` | type |  |
| `GridListRenderProps` | type |  |
| `Group` | function | Lays out related controls as one `group`; tracks hover and focus-within for its styling. |
| `GroupContext` | value |  |
| `GroupProps` | type |  |
| `GroupRenderProps` | type |  |
| `HEADING_CLASS_NAME` | value |  |
| `Header` | value | The heading of a collection section (`ListBoxSection`, `MenuSection`, ...): the first child of the section. |
| `HeaderContext` | value | Slot context of `Header`: a section supplies the `id` its group is labelled by. |
| `HeaderProps` | type |  |
| `HeaderRenderProps` | type |  |
| `Heading` | function | A `heading` role text. |
| `HeadingContext` | value | Slot context of `Heading`: a parent (a dialog, a card) supplies the props of its heading. |
| `HeadingProps` | type |  |
| `HeadingRenderProps` | type |  |
| `HoverCard` | function | The card of a `HoverCardTrigger`: a non-modal popover, so focus stays where it is until Tab moves into it. |
| `HoverCardProps` | type |  |
| `HoverCardTrigger` | function | Shows the `HoverCard` beside its trigger while the trigger or the card is pointed at or has keyboard focus; Escape and scrolling the trigger away close it. |
| `HoverCardTriggerProps` | type |  |
| `HoverResult` | type |  |
| `I18nProvider` | function | Sets the locale of everything below it; `run()` mounts one with the configured locale at the root. |
| `I18nProviderProps` | type |  |
| `ICON_NAMES` | value | The bundled icons. |
| `Icon` | function | A bundled icon in the color of the surrounding text: vector artwork on a graphics terminal, one plain character on cells. |
| `IconName` | type |  |
| `IconProps` | type |  |
| `Image` | function | A raster image in a box of terminal cells. |
| `ImageBounds` | type |  |
| `ImageCrop` | type |  |
| `ImageFit` | type |  |
| `ImageProps` | type |  |
| `ImageRenderProps` | type |  |
| `Input` | function |  |
| `InputContext` | value | `anchor` marks the box a lone `Input` draws: a popup hangs under that, not under the text inside it. |
| `InputModifier` | type |  |
| `InputProps` | type |  |
| `InputRenderProps` | type |  |
| `ItemDropTarget` | type | Between two items (`before`/`after`) or on one. |
| `KEYBOARD_CLASS_NAME` | value |  |
| `Key` | re-export | From `react-stately`. |
| `Keyboard` | function | A key legend (`Ctrl+K`): text styled as a keycap. |
| `KeyboardContext` | value | Slot context of `Keyboard`: a parent (a menu, a command list) supplies the props of its key legends. |
| `KeyboardEvent` | type | A key event for a component handler. |
| `KeyboardProps` | type |  |
| `KeyboardRenderProps` | type |  |
| `KeyboardResult` | type |  |
| `LABEL_CLASS_NAME` | value | Default utilities (theme tokens only). |
| `Label` | function | The visible name of a field: a `text` that names the control through `aria-labelledby`. |
| `LabelContext` | value | Slot context of `Label`: a field provides the label `id` and the press-to-focus handler. |
| `LabelProps` | type |  |
| `LabelRenderProps` | type |  |
| `LabelResult` | type |  |
| `Link` | function | A pressable `link`: Enter or a click presses it, Space does not. |
| `LinkContext` | value |  |
| `LinkProps` | type |  |
| `LinkRenderProps` | type |  |
| `ListBox` | function | A list of options to choose from: static `ListBoxItem`s and `ListBoxSection`s, or `items` with a function child. |
| `ListBoxContext` | value | Slot context of `ListBox`: a select or combo box supplies the props of its list. |
| `ListBoxItem` | value | One option of a `ListBox`. |
| `ListBoxItemProps` | type |  |
| `ListBoxItemRenderProps` | type |  |
| `ListBoxProps` | type |  |
| `ListBoxRenderProps` | type |  |
| `ListBoxSection` | value | A titled group of `ListBox` options: a `Header` child names it, the other children are its items. |
| `ListBoxSectionProps` | type |  |
| `ListBoxSectionRenderProps` | type |  |
| `ListLayout` | class | Fixed-height rows in cells; pass it to `Virtualizer` as `layout`, as with React Aria. |
| `ListLayoutOptions` | type | Sizes of a layout, in terminal cells. |
| `ListStateContext` | value | The list state a `ListBox` renders instead of building its own (a select owns the state of its list). |
| `Locale` | type |  |
| `MARKDOWN_CLASSES` | value |  |
| `MARKDOWN_DEFAULTS` | value |  |
| `MAX_CANVAS_ALT_LENGTH` | value |  |
| `MAX_CANVAS_CELLS` | value |  |
| `MAX_LOCAL_FAILURE_DIAGNOSTIC_BYTES` | value | Keep local failure reports useful without turning them into stack traces. |
| `MAX_LOCAL_FAILURE_DIAGNOSTIC_DEPTH` | value |  |
| `MAX_LOCAL_FAILURE_DIAGNOSTIC_TEXT_BYTES` | value |  |
| `MAX_TERMINAL_SURFACE_COLUMNS` | value |  |
| `MAX_TERMINAL_SURFACE_INPUT_BYTES` | value |  |
| `MAX_TERMINAL_SURFACE_LINE_LENGTH` | value |  |
| `MAX_TERMINAL_SURFACE_POINTER_CAPTURES` | value |  |
| `MAX_TERMINAL_SURFACE_ROWS` | value |  |
| `MAX_TERMINAL_SURFACE_SCROLLBACK_ROWS` | value |  |
| `Markdown` | function | Markdown drawn as SyTUI elements. |
| `MarkdownBlocks` | type | The parsed blocks of the latest source; a block that did not change keeps its identity. |
| `MarkdownClasses` | type | The classes of every element `Markdown` draws; each is replaceable through `classes`. |
| `MarkdownContext` | value | Slot context of `Markdown`: a parent supplies the props of the documents below it. |
| `MarkdownDefaults` | type | Every default of `Markdown`; a prop, when given, replaces the value of the same name. |
| `MarkdownMarkers` | type | What the glyphs before list items are. |
| `MarkdownProps` | type |  |
| `MarkdownRange` | type | A window of top-level blocks. |
| `MarkdownStream` | class | Parses a growing Markdown source without parsing it all again. |
| `MediaSource` | type |  |
| `Menu` | function | A list of commands: static `MenuItem`s, `MenuSection`s and `SubmenuTrigger`s, or `items` with a function child. |
| `MenuContext` | value | Slot context of `Menu`: `MenuTrigger` and `SubmenuTrigger` supply the props of their menu. |
| `MenuItem` | value | One command of a `Menu`. |
| `MenuItemProps` | type |  |
| `MenuItemRenderProps` | type |  |
| `MenuProps` | type |  |
| `MenuRenderProps` | type |  |
| `MenuSection` | value | A titled group of `Menu` items: a `Header` child names it, the other children are its items. |
| `MenuSectionProps` | type |  |
| `MenuSectionRenderProps` | type |  |
| `MenuTrigger` | function | Connects a trigger `Button` to the `Popover` and `Menu` beside it: a press toggles the menu (a key press focuses its first item), ArrowDown and ArrowUp on the button open it at the first and last item, and the button reports `aria-expanded`. |
| `MenuTriggerProps` | type |  |
| `Meter` | function | A quantity within a known range (disk use, battery): a `meter` with a cell-accurate track and its value text. |
| `MeterProps` | type |  |
| `MeterRenderProps` | type |  |
| `Modal` | function | The surface of a modal: holds a `Dialog`, centred by its `ModalOverlay`. |
| `ModalContext` | value | Slot context of `ModalOverlay` and `Modal`: `DialogTrigger` provides `invokerId`. |
| `ModalOverlay` | function | The full-viewport layer of a modal: a backdrop and the focus scope around a `Modal`. |
| `ModalOverlayProps` | type |  |
| `ModalOverlayRenderProps` | type |  |
| `ModalProps` | type |  |
| `ModalRenderProps` | type |  |
| `Notice` | function | A message that stays in the page. |
| `NoticeDescription` | value |  |
| `NoticeProps` | type |  |
| `NoticeTitle` | value |  |
| `NumberField` | function | A text field for a number: `NumberField` > `Group` > `Input` + `Button slot="decrement"` and `Button slot="increment"`, plus `Label`, `Text slot="description"` and `FieldError`. |
| `NumberFieldContext` | value |  |
| `NumberFieldProps` | type |  |
| `NumberFieldRenderProps` | type |  |
| `OverlayArrow` | function | Points at the trigger and takes no layout space. |
| `OverlayArrowProps` | type |  |
| `OverlayArrowRenderProps` | type |  |
| `OverlayTriggerStateContext` | value | The open state of the overlay trigger above; `DialogTrigger` and `Popover` provide it to their children. |
| `Pagination` | function | Previous, page and next links, as a `navigation` region; the current page's link carries `aria-current="page"`. |
| `PaginationProps` | type |  |
| `PaginationRenderProps` | type |  |
| `PointerEvent` | type | `onPointerDown/Move/Up/Cancel`: cell coordinates, window-relative and element-relative. |
| `Popover` | function | An anchored overlay that opens beside its trigger, flips at the viewport edge, and dismisses on Escape or a press outside (the press is consumed, so it never reaches what is underneath). |
| `PopoverContext` | value | Slot context of `Popover`: `DialogTrigger` provides `triggerRef` and `trigger`. |
| `PopoverProps` | type |  |
| `PopoverRenderProps` | type |  |
| `PressEvent` | type | `onPress`, `onPressStart`, `onPressEnd`: `pointerType` is `"keyboard"` for Enter/Space and `"mouse"` for a click. |
| `PressProps` | type |  |
| `PressResult` | type |  |
| `ProgressBar` | function | Progress of a task: a `progressbar` with a cell-accurate track and its value text. |
| `ProgressBarProps` | type |  |
| `ProgressBarRenderProps` | type |  |
| `ProvidedValue` | type |  |
| `Provider` | function | Nests the provided values around `children`; the first is outermost. |
| `Radio` | function | One choice of a `RadioGroup`; Space or a click selects it, the arrow keys move between radios. |
| `RadioContext` | value |  |
| `RadioGroup` | function | Owns which `Radio` is selected. |
| `RadioGroupContext` | value |  |
| `RadioGroupProps` | type |  |
| `RadioGroupRenderProps` | type |  |
| `RadioGroupStateContext` | value | The state of the enclosing `RadioGroup`, which owns the selection of its radios. |
| `RadioProps` | type |  |
| `RadioRenderProps` | type |  |
| `RangeCalendar` | function | A calendar that selects a span of dates: the first press (or Enter) anchors the range and the second ends it; moving the focus or hovering shows the span in between, Escape drops the anchor. |
| `RangeCalendarContext` | value | Slot context of `RangeCalendar`: a date range picker's popover provides the props of its calendar. |
| `RangeCalendarProps` | type |  |
| `RangeCalendarStateContext` | value | The state of the nearest `RangeCalendar`. |
| `RenderContext` | type | Context supplied to high-level source renders. |
| `RenderProps` | type |  |
| `RenderValues` | type | Each value publishes a `data-*` attribute (`isHovered` -> `data-hovered`). |
| `ResizableHandle` | function | The line between two panels: a `separator` that moves with the pointer and the arrow keys. |
| `ResizableHandleProps` | type |  |
| `ResizableHandleRenderProps` | type |  |
| `ResizablePanel` | function | One share of a `ResizablePanelGroup`. |
| `ResizablePanelGroup` | function | Panels that share a row or a column, with a `ResizableHandle` between two of them to move the edge by pointer or keys. |
| `ResizablePanelGroupProps` | type |  |
| `ResizablePanelGroupRenderProps` | type |  |
| `ResizablePanelProps` | type |  |
| `ResizablePanelRenderProps` | type |  |
| `ResolvedRenderProps` | type |  |
| `RootDropTarget` | type | On the collection itself (an empty list, or past its last item). |
| `RootMenuTriggerStateContext` | value | The open state of the `MenuTrigger` above; submenus open and close through it. |
| `Row` | value | Describes a row (its `id` is the key) for the `Table` to render; never mounted. |
| `RowProps` | type |  |
| `RowRenderProps` | type |  |
| `RunOptions` | type | Options for `run`: the application options plus every `SytuiConfig` setting. |
| `SEPARATOR_CLASS_NAMES` | value | A border lies on the edge of its cell; on pixels the line is painted in the middle of it. |
| `ScreenMode` | type |  |
| `ScrollPanel` | function | A scrolling column with a draggable scrollbar; a press beside the thumb pages toward it. |
| `ScrollPanelProps` | type |  |
| `Scrollback` | function | Finished output that belongs to the terminal's scrollback rather than the live screen. |
| `ScrollbackMark` | type | What a `<Scrollback>` item is to a terminal that knows shell integration marks (OSC 133): a prompt, the start of output, or the end of a command with its exit code. |
| `ScrollbackProps` | type |  |
| `SearchField` | function | A text field for queries: Escape clears a non-empty value (an empty one lets Escape travel on), Enter calls `onSubmit`, or without one submits the enclosing `Form`, and a `Button` inside it clears (`ButtonContext` gives it the clear press, `aria-label="Clear search"` and no Tab stop). |
| `SearchFieldContext` | value |  |
| `SearchFieldProps` | type | `value`, `defaultValue`, `onChange`, `name`, `isDisabled`, `isReadOnly`, `isRequired`, `isInvalid`, `validate`, `validationBehavior`, `autoFocus` and `slot` as for `TextField`, plus: |
| `SearchFieldRenderProps` | type |  |
| `Select` | function | A labelled choice of one option from a popup list: compose `Label`, a `Button` with a `SelectValue`, `Text slot="description"`, `FieldError` and a `Popover` holding a `ListBox` (a literal element, also in what a function child returns: the select builds its items from it). |
| `SelectContext` | value | Slot context of `Select`. |
| `SelectProps` | type |  |
| `SelectRenderProps` | type |  |
| `SelectStateContext` | value | The state of the `Select` above; `SelectValue` reads the selected item from it. |
| `SelectValue` | function | The selected item of the enclosing `Select`, or its placeholder: put it in the trigger `Button`. |
| `SelectValueContext` | value | Slot context of `SelectValue`: a `Select` provides its `id` (the trigger's name includes it) and placeholder. |
| `SelectValueProps` | type |  |
| `SelectValueRenderProps` | type |  |
| `Selection` | re-export | From `react-stately`. |
| `SelectionEvent` | type | Caret and selection of an input, in UTF-16 offsets. |
| `SelectionIndicator` | function | Marks the selected item of a group and glides to the next one when the selection moves. |
| `SelectionIndicatorContext` | value |  |
| `SelectionIndicatorProps` | type |  |
| `SelectionIndicatorRenderProps` | type |  |
| `Separator` | function | A rule between groups of content. |
| `SeparatorContext` | value |  |
| `SeparatorProps` | type |  |
| `SeparatorRenderProps` | type |  |
| `SharedElement` | function | An element that glides from where a same-named one just was. |
| `SharedElementContext` | value | The scope `SharedElement`s read; `null` outside a `SharedElementTransition`. |
| `SharedElementProps` | type |  |
| `SharedElementRenderProps` | type |  |
| `SharedElementTransition` | function | Scopes a set of `SharedElement`s: when an element named `name` leaves and another with the same name arrives in the same commit, the arrival glides from where the other was. |
| `SharedElementTransitionProps` | type |  |
| `Sheet` | function | A `ModalOverlay` with a panel of its own, docked to one edge and half as deep by default. |
| `SheetProps` | type |  |
| `SheetRenderProps` | type |  |
| `SheetSide` | type |  |
| `Sidebar` | function | A column of navigation beside the content: header, scrolling content and footer. |
| `SidebarContent` | function | The middle of the sidebar, which scrolls when its groups do not fit. |
| `SidebarFooter` | function |  |
| `SidebarGroup` | function | Items that belong together, named by their `SidebarGroupLabel`. |
| `SidebarGroupLabel` | function | The heading of a `SidebarGroup`; a rail of icons has no room for it. |
| `SidebarHeader` | function |  |
| `SidebarInset` | function | The area beside the sidebar. |
| `SidebarItem` | function | A row of the sidebar that does something when pressed; `aria-current` marks where the user is. |
| `SidebarItemProps` | type |  |
| `SidebarItemRenderProps` | type |  |
| `SidebarProps` | type |  |
| `SidebarProvider` | function | Holds whether the `Sidebar` is open, for it, its `SidebarTrigger` and the content beside it. |
| `SidebarProviderProps` | type |  |
| `SidebarRenderProps` | type |  |
| `SidebarSectionProps` | type |  |
| `SidebarSeparator` | function |  |
| `SidebarState` | type |  |
| `SidebarTrigger` | function | Opens and closes the sidebar. |
| `Skeleton` | function | A pulsing block in the place of content that is still loading; still under reduced motion. |
| `SkeletonProps` | type |  |
| `Slider` | function |  |
| `SliderContext` | value |  |
| `SliderOrientation` | type |  |
| `SliderOutput` | function |  |
| `SliderOutputProps` | type |  |
| `SliderOutputRenderProps` | type |  |
| `SliderProps` | type |  |
| `SliderRenderProps` | type |  |
| `SliderThumb` | function |  |
| `SliderThumbProps` | type |  |
| `SliderThumbRenderProps` | type |  |
| `SliderTrack` | function | A press moves the nearest thumb, which then follows the pointer until release, wherever it is. |
| `SliderTrackProps` | type |  |
| `SliderTrackRenderProps` | type |  |
| `SlottedContextValue` | type |  |
| `SlottedValue` | type |  |
| `SourceTransaction` | type |  |
| `SourceTransactionScheduler` | type |  |
| `SpacingDensity` | type | How padding, margin and gap round a part of a cell: `up` takes the nearest cell and keeps at least one for any non-zero length, `nearest` lets less than half a cell be none, `floor` keeps whole cells only. |
| `Spinner` | function | Work of unknown length: a one-cell glyph that turns every 80 ms, still under reduced motion. |
| `SpinnerProps` | type |  |
| `StateEvent` | type | `onHoverStart`/`onHoverEnd`/`onFocus`/`onBlur`. |
| `StdioInputOwnership` | type | Controls whether a high-level app may change stdin flow state. |
| `StyleContrastResult` | type |  |
| `StyleEnvironment` | type |  |
| `StyleProp` | type |  |
| `SubmenuTrigger` | value | An item of a `Menu` that opens a submenu: its first child is the `MenuItem`, its second the `Popover` with the submenu's `Menu`. |
| `SubmenuTriggerProps` | type |  |
| `Switch` | function |  |
| `SwitchContext` | value |  |
| `SwitchProps` | type |  |
| `SwitchRenderProps` | type |  |
| `SytuiAccessibilityNode` | type |  |
| `SytuiAccessibilitySnapshot` | type |  |
| `SytuiActionHandlers` | type | Command handlers keyed by the command ID authored in TSX. |
| `SytuiActionLinkMetadata` | type | Immutable, terminal-safe link facts delivered to an app-owned opener. |
| `SytuiActionPointerMetadata` | type |  |
| `SytuiActionPolicy` | type | Policy for commands that have no entry in the action map. |
| `SytuiAdapterResult` | type |  |
| `SytuiAdvancedAppOptions` | type | Host integration for embedders and tests, nested so the default options stay semantic. |
| `SytuiApp` | type | The lifecycle surface returned by the high-level facade. |
| `SytuiAppError` | class | A bounded, credential-redacted error owned by the public facade. |
| `SytuiAppErrorOptions` | type | Options for constructing a public application error. |
| `SytuiAppOptions` | type |  |
| `SytuiAppSnapshot` | type |  |
| `SytuiAppState` | type |  |
| `SytuiAuthorStyle` | type |  |
| `SytuiCanonicalKeySequence` | type |  |
| `SytuiCapabilityContactPolicy` | type |  |
| `SytuiCapabilityEvidence` | type |  |
| `SytuiCapabilityInspection` | type |  |
| `SytuiCapabilityModeState` | type |  |
| `SytuiCapabilityRecognition` | type |  |
| `SytuiCapabilityRecord` | type |  |
| `SytuiCapabilitySnapshot` | type |  |
| `SytuiCapabilitySource` | type |  |
| `SytuiCapabilityState` | type |  |
| `SytuiCellFrame` | type |  |
| `SytuiCellLinkRecord` | type |  |
| `SytuiCellStyleRecord` | type |  |
| `SytuiClassNameValue` | type | Conditional class values accepted by the facade's `cx` helper. |
| `SytuiClipboard` | type | Clipboard access through the terminal, serialized with rendered frames. |
| `SytuiClipboardItem` | type | One clipboard entry in one MIME type, as the terminal delivered it. |
| `SytuiClipboardReadFailure` | type |  |
| `SytuiClipboardReadOptions` | type |  |
| `SytuiClipboardReadReceipt` | type | Outcome of one clipboard read through the Kitty clipboard protocol (OSC 5522). |
| `SytuiClipboardTarget` | type | Which selection an OSC 52 write fills: the system clipboard, or the X11 primary selection where there is one. |
| `SytuiClipboardWriteOptions` | type |  |
| `SytuiClipboardWriteReceipt` | type | Outcome of one clipboard write. |
| `SytuiCloseIssue` | type |  |
| `SytuiCloseReport` | type |  |
| `SytuiCloseStep` | type |  |
| `SytuiColorDepth` | type |  |
| `SytuiColorSchemePreference` | type | `auto` follows the background colour the terminal reports. |
| `SytuiCommandContext` | type |  |
| `SytuiCommandDefinition` | type |  |
| `SytuiCommandInvocation` | type |  |
| `SytuiCommandSource` | type |  |
| `SytuiCompiledKeymap` | type |  |
| `SytuiComposedClassName` | type | Structural brand shared by source and packed declaration graphs. |
| `SytuiConfidence` | type | How sure a detection is: - `observed`: the terminal reported it (probe reply or live behaviour recorded in the capability ledger); - `declared`: an environment variable names exactly this value, such as `TMUX` or `KITTY_WINDOW_ID`; - `inferred`: derived from other evidence (`TERM`, a per-terminal capability table, a marker that a multiplexer or an SSH hop may have carried over from another terminal, or the absence of markers); - `unknown`: no evidence; the value is the safe default. |
| `SytuiConfig` | type | Project configuration: `sytui.config.ts\|mts\|js\|mjs` default-exports this, and `run(app, config)` accepts the same keys. |
| `SytuiConptyBuild` | type | Bounded Windows build evidence used to select the ConPTY route. |
| `SytuiDetection` | type | One detected fact with the evidence that produced it. |
| `SytuiEnvironment` | type | What `useEnvironment()` returns. |
| `SytuiError` | type | The serializable error shape exposed by the SyTUI facade. |
| `SytuiEventDispatchResult` | type |  |
| `SytuiExternalEditorAdapter` | type |  |
| `SytuiExternalEditorAdapterOptions` | type |  |
| `SytuiExternalEditorCompletion` | type |  |
| `SytuiExternalEditorHandoff` | type |  |
| `SytuiExternalEditorHandoffContext` | type |  |
| `SytuiExternalEditorHandoffOptions` | type |  |
| `SytuiExternalEditorMode` | type |  |
| `SytuiExternalEditorOutcome` | type |  |
| `SytuiExternalEditorReceipt` | type |  |
| `SytuiExternalEditorRequest` | type |  |
| `SytuiFailureDiagnostic` | type | A bounded, local-only view of a render or input failure. |
| `SytuiFailureDiagnosticCategory` | type |  |
| `SytuiFailureDiagnosticOptions` | type | Optional local context. |
| `SytuiFailureDiagnosticStage` | type |  |
| `SytuiFocusScopeDefinition` | type |  |
| `SytuiFrameAccessibility` | type | What the application sees of one committed frame. |
| `SytuiFrameCell` | type |  |
| `SytuiFrameNode` | type | One element carrying a `data-testid`, as the committed frame placed it. |
| `SytuiFramedRenderOutput` | type |  |
| `SytuiGraphicsRoute` | type | How the native session reaches the terminal: the graphics route it selects. |
| `SytuiHandle` | type | The running application, returned synchronously by `run`. |
| `SytuiHitRegion` | type |  |
| `SytuiInputBinding` | type | Connects a text controller to the `<Input>` with the same node ID. |
| `SytuiInputClipboard` | type |  |
| `SytuiInputClipboardCapability` | type |  |
| `SytuiInputClipboardOperationOptions` | type |  |
| `SytuiInputClipboardReadReceipt` | type |  |
| `SytuiInputClipboardResult` | type |  |
| `SytuiInputClipboardWriteReceipt` | type |  |
| `SytuiInputClipboardWriter` | type | Returns `true` once the application has written the text. |
| `SytuiInputCompositionPhase` | type | Native IME phases carried without guessing terminal key sequences. |
| `SytuiInputControlEvent` | type |  |
| `SytuiInputEofEvent` | type |  |
| `SytuiInputErrorCode` | type |  |
| `SytuiInputErrorEvent` | type |  |
| `SytuiInputEvent` | type |  |
| `SytuiInputEventBase` | type |  |
| `SytuiInputFocusEvent` | type |  |
| `SytuiInputKeyEvent` | type |  |
| `SytuiInputKeyEventType` | type |  |
| `SytuiInputModifier` | type |  |
| `SytuiInputMouseEvent` | type |  |
| `SytuiInputPasteEvent` | type |  |
| `SytuiInputPointerEvent` | type |  |
| `SytuiInputReadReceipt` | type |  |
| `SytuiInputReplyEvent` | type |  |
| `SytuiInputResizeEvent` | type |  |
| `SytuiInputSignal` | type |  |
| `SytuiInputSignalEvent` | type |  |
| `SytuiInputStream` | type |  |
| `SytuiInputStringKind` | type |  |
| `SytuiInputTextEvent` | type |  |
| `SytuiInteraction` | type | Programmatic input surface shared by terminal hosts and deterministic tests. |
| `SytuiInteractionArtifacts` | type |  |
| `SytuiInteractionContext` | type |  |
| `SytuiInteractionDispatchResult` | type |  |
| `SytuiInteractionError` | type |  |
| `SytuiInteractionOptions` | type | Callback-only interaction customization; registry construction stays internal. |
| `SytuiInteractionReceipt` | type |  |
| `SytuiInteractionRect` | type |  |
| `SytuiInteractionResult` | type |  |
| `SytuiInteractionRoute` | type |  |
| `SytuiInteractionSnapshot` | type |  |
| `SytuiInteractionTarget` | type |  |
| `SytuiInterruptOptions` | type |  |
| `SytuiJobControlHooks` | type |  |
| `SytuiJobControlSignal` | type |  |
| `SytuiKeySequenceConflict` | type |  |
| `SytuiKeySequenceContract` | type | A normalized route available while a composite key prefix is pending. |
| `SytuiKeySequenceInput` | type | `ctrl` is read as `control`, and `mod` as Command (`super`) on macOS, `control` elsewhere. |
| `SytuiKeySequenceProgress` | type | `contracts` and `conflicts` are computed on first read. |
| `SytuiKeyStroke` | type |  |
| `SytuiKeyboardOutcome` | type |  |
| `SytuiKeymapBinding` | type |  |
| `SytuiKeymapCommandSpec` | type | A human-readable application keymap command definition. |
| `SytuiKeymapCompileOptions` | type |  |
| `SytuiKeymapConflictDiagnostic` | type |  |
| `SytuiKeymapDocument` | type |  |
| `SytuiKeymapInput` | type |  |
| `SytuiKeymapInspection` | type | Shared inspection projection for keyboard legends and command palettes. |
| `SytuiKeymapLayer` | type |  |
| `SytuiKeymapLayerSpec` | type | A named keymap layer with explicit ownership. |
| `SytuiKeymapLegendEntry` | type |  |
| `SytuiKeymapLegendRoute` | type |  |
| `SytuiKeymapTimeoutProfile` | type |  |
| `SytuiLayoutGrid` | type | What layout counts in where pixels draw text: terminal cells or fractions of a device pixel. |
| `SytuiLoggingConfig` | type | Diagnostic logging; `SYTUI_LOG=<level>[,file=<path>]` overrides it for one run. |
| `SytuiMeasuredScroll` | type | One accepted native scroll witness and its generation-bound owner target. |
| `SytuiMeasuredScrollLookup` | type | Resolve measured scroll geometry for one canonical public decimal node id. |
| `SytuiMouseCapturePolicy` | type | Controls physical terminal mouse reporting independently from render styles. |
| `SytuiMultiplexer` | type |  |
| `SytuiNativeOnlyRenderOutput` | type | Semantic output whose visual frame is produced by the native bridge. |
| `SytuiNativeSession` | type |  |
| `SytuiNativeSessionInjection` | type | Native session injection accepted by the application options. |
| `SytuiNodeId` | type |  |
| `SytuiNotificationRoute` | type | The desktop-notification sequences a terminal may understand, or the bell for one that has none. |
| `SytuiNotificationSetting` | type | Which notification sequence `notify` uses: `auto` picks the one the detected terminal reads, a route forces it, `off` emits nothing. |
| `SytuiNotificationUrgency` | type |  |
| `SytuiNotify` | type | Desktop notification through the terminal, serialized with rendered frames. |
| `SytuiNotifyOptions` | type |  |
| `SytuiNotifyReceipt` | type | Outcome of one notification. |
| `SytuiOutputStream` | type |  |
| `SytuiOwnedProcessHooks` | type | Complete process capabilities required by the owned high-level runner. |
| `SytuiOwnerSpan` | type |  |
| `SytuiPasteOptions` | type |  |
| `SytuiPasteReceipt` | type | What `receivePaste` found. |
| `SytuiPointerAxis` | type |  |
| `SytuiPointerCapability` | type |  |
| `SytuiPointerContactPolicy` | type |  |
| `SytuiPointerDevice` | type |  |
| `SytuiPointerMetadata` | type |  |
| `SytuiPointerOutcome` | type |  |
| `SytuiPointerPhase` | type |  |
| `SytuiPointerWheelDirection` | type |  |
| `SytuiProcessFailureEvent` | type | Process failures that require terminal restoration before default handling. |
| `SytuiProcessHooks` | type |  |
| `SytuiProcessSignal` | type | Signals the owned Node boundary can observe before restoring the terminal. |
| `SytuiProfileConfig` | type | Developer profiling; `SYTUI_PROFILE` overrides it for one run. |
| `SytuiProgramStatusSupport` | type | Whether the terminal keeps the status programs report with `OSC 7501` (working, done and so on). |
| `SytuiProgress` | type | Progress as `<progress>` has it: `value` of `max` (default 1), indeterminate without a `value`. |
| `SytuiReceivedFile` | type | A file the user pasted or dropped: its bytes from the clipboard, or its path. |
| `SytuiRenderContext` | type |  |
| `SytuiRenderFeedbackLoop` | type | Evidence passed to `onRenderFeedbackLoop` when a render keeps asking for its own next frame. |
| `SytuiRenderOptions` | type |  |
| `SytuiRenderOutput` | type |  |
| `SytuiRenderReason` | type |  |
| `SytuiRenderRoot` | type |  |
| `SytuiRendererPreference` | type |  |
| `SytuiResolvedConfig` | type | Every setting after merging; `theme` and `colorDepth` stay absent when nobody set them. |
| `SytuiResourceProfile` | type | Terminal output budgets enforced by the high-level facade and Node host. |
| `SytuiRunOutcome` | type |  |
| `SytuiRunReceipt` | type |  |
| `SytuiRunSignal` | type |  |
| `SytuiSceneRenderCommandTarget` | type |  |
| `SytuiSceneRenderParent` | type |  |
| `SytuiSequenceReceipt` | type | Outcome of one `writeSequence`. |
| `SytuiSignalPolicy` | type |  |
| `SytuiSourceChange` | type | One coalesced source change carried by an explicit commit. |
| `SytuiSourceChangeKind` | type | The bounded origin of one source scheduler invalidation. |
| `SytuiSourceCommit` | type | One published source invalidation commit. |
| `SytuiSourceScheduler` | type | The bounded invalidation scheduler of one source bridge. |
| `SytuiSourceSchedulerOptions` | type |  |
| `SytuiSourceTransaction` | type | Handle for one nested source transaction. |
| `SytuiStepReceipt` | type |  |
| `SytuiStrings` | type | The words of one language; what is absent stays as it was. |
| `SytuiStyleAttribute` | type |  |
| `SytuiStyleClassName` | type | Bounded Tailwind-like class text for facade-owned component contracts. |
| `SytuiStyleClassNameForTheme` | type | Class vocabulary derived from a literal public theme. |
| `SytuiStyleLength` | type |  |
| `SytuiStylePredicate` | type |  |
| `SytuiStyleRecipe` | type |  |
| `SytuiStyleTokenName` | type | Built-in semantic token names used by the Tailwind-like utility vocabulary. |
| `SytuiStyleUtilityToken` | type | One statically discoverable utility accepted by facade-owned components. |
| `SytuiStyleVariant` | type |  |
| `SytuiTerminalColors` | type | The terminal's own colours, as it answered `OSC 10`, `OSC 11` and `OSC 4`. |
| `SytuiTerminalColorsRead` | type | Asks the terminal for its own colours; every call asks again, and calls made while a question is out share it. |
| `SytuiTerminalDimensions` | type |  |
| `SytuiTerminalEnvironment` | type |  |
| `SytuiTerminalName` | type |  |
| `SytuiTerminalProgress` | type | Shows progress on the terminal's tab or taskbar (`OSC 9 ; 4`); `null` removes it, as does closing the app. |
| `SytuiTerminalProgressReceipt` | type |  |
| `SytuiTerminalReplies` | type | The terminal's own answers to the start-up questions; `null` fields were not answered. |
| `SytuiTerminalTitle` | type | Sets the terminal window or tab title (`OSC 2`). |
| `SytuiTerminalTitleReceipt` | type | Outcome of one terminal-title write. |
| `SytuiTextFont` | type | The font that draws text over Kitty graphics: SyTUI's own or the terminal's. |
| `SytuiTextInputController` | type | Structural, so the concrete controller type stays private. |
| `SytuiTheme` | type |  |
| `SytuiThemeBranch` | type |  |
| `SytuiThemeGlyph` | type | Both forms of one glyph, for terminals with and without Unicode. |
| `SytuiThemeMode` | type |  |
| `SytuiTransactionContext` | type |  |
| `SytuiTransactionOptions` | type |  |
| `SytuiTransactionReceipt` | type |  |
| `SytuiTransactionRollbackOutcome` | type |  |
| `SytuiUIElementKind` | type |  |
| `SytuiUIPropValue` | type |  |
| `SytuiUint64String` | type |  |
| `SytuiVisualLayer` | type |  |
| `SytuiWriteReceipt` | type | Public write result; session and writer receipts remain host-owned. |
| `SytuiWriteSequence` | type | Writes one or more complete OSC strings, each ended by BEL or ST, bare or in tmux passthrough. |
| `TERMINAL_SURFACE_DISCLOSURE` | value |  |
| `TERMINAL_SURFACE_PROTOCOL` | value |  |
| `TEXT_CLASS_NAME` | value |  |
| `Tab` | value | Describes a tab for the `TabList` to render; never mounted. |
| `TabList` | function | Arrow keys move between tabs and wrap; with automatic activation, focus selects. |
| `TabListProps` | type |  |
| `TabListRenderProps` | type |  |
| `TabPanel` | function | Mounted only while its tab is selected. |
| `TabPanelProps` | type |  |
| `TabPanelRenderProps` | type |  |
| `TabProps` | type |  |
| `TabRenderProps` | type |  |
| `Table` | function | Tab reaches one stop and the arrow keys move between rows, cells and column headers. |
| `TableBody` | value | Describes the body for the `Table` to render; never mounted. |
| `TableContext` | value |  |
| `TableHeader` | value | Describes the columns for the `Table` to render; never mounted. |
| `TableHeaderProps` | type |  |
| `TableLayout` | class | Keeps the header rows mounted and windows the body rows below them. |
| `TableProps` | type |  |
| `TableRenderProps` | type |  |
| `Tabs` | function |  |
| `TabsContext` | value |  |
| `TabsProps` | type |  |
| `TabsRenderProps` | type |  |
| `Tag` | value | Describes a tag for the `TagList` to render; never mounted. |
| `TagGroup` | function |  |
| `TagGroupProps` | type |  |
| `TagGroupRenderProps` | type |  |
| `TagList` | function | Arrow keys move between tags; Backspace and Delete remove them when the group has `onRemove`. |
| `TagListProps` | type |  |
| `TagListRenderProps` | type |  |
| `TagProps` | type |  |
| `TagRenderProps` | type |  |
| `TailwindSnapshot` | type | A precompiled stylesheet: the official Tailwind CSS of a known set of class tokens, produced at build time by `compileTailwindSnapshot` and loaded through the `snapshot` Tailwind option. |
| `TerminalSurface` | function | Lays a child terminal's cells out as text rows. |
| `TerminalSurfaceController` | class | Headless state for a child terminal. |
| `TerminalSurfaceControllerLike` | type |  |
| `TerminalSurfaceControllerOptions` | type |  |
| `TerminalSurfaceFrame` | type |  |
| `TerminalSurfacePoint` | type |  |
| `TerminalSurfaceProcessProps` | type |  |
| `TerminalSurfaceProps` | type |  |
| `TerminalSurfaceRenderProps` | type |  |
| `TerminalSurfaceSelection` | type |  |
| `TerminalSurfaceSize` | type |  |
| `TerminalSurfaceSnapshot` | type |  |
| `TerminalSurfaceState` | type |  |
| `TerminalSurfaceViewport` | type |  |
| `Text` | function |  |
| `TextArea` | function |  |
| `TextAreaContext` | value | `TextField` wires it like `Input`, minus Enter-submits. |
| `TextAreaProps` | type |  |
| `TextContext` | value |  |
| `TextField` | function | Enter submits the enclosing `Form`. |
| `TextFieldContext` | value |  |
| `TextFieldProps` | type |  |
| `TextFieldRenderProps` | type |  |
| `TextProps` | type |  |
| `TextRenderProps` | type |  |
| `ThemeColorDepth` | type |  |
| `ThemeCompiler` | type |  |
| `ThemeCompilerEnvironment` | type |  |
| `ThemeContractError` | type |  |
| `ThemeContrastResult` | type |  |
| `ThemeGlyphName` | type | A semantic glyph identity that remains assignable to public text props. |
| `ThemeGlyphNameOf` | type |  |
| `ThemeProvider` | function | Declares a native theme scope. |
| `ThemeProviderProps` | type |  |
| `ThemeRecipeName` | type |  |
| `ThemeResolved` | type |  |
| `ThemeResult` | type |  |
| `ThemeToken` | type | A token reference that remains assignable to public style string fields. |
| `ThemeTokenName` | type |  |
| `ThemeUtilityAliasName` | type |  |
| `ThemeVariables` | type |  |
| `TimeField` | function | A time typed in segments, with AM/PM in a 12-hour locale. |
| `TimeFieldContext` | value |  |
| `TimeFieldProps` | type |  |
| `TimeFieldStateContext` | value |  |
| `Toast` | function | An `alert` named by `Text slot="title"`; a `Button slot="close"` inside dismisses it. |
| `ToastContent` | function |  |
| `ToastContentProps` | type |  |
| `ToastContext` | value |  |
| `ToastPlacement` | type |  |
| `ToastProps` | type |  |
| `ToastQueue` | re-export | From `react-stately/useToastState`. |
| `ToastRegion` | function | Render it directly in the application root. |
| `ToastRegionContext` | value |  |
| `ToastRegionProps` | type |  |
| `ToastRegionRenderProps` | type |  |
| `ToastRenderProps` | type |  |
| `ToastStateContext` | value |  |
| `ToggleButton` | function |  |
| `ToggleButtonContext` | value |  |
| `ToggleButtonGroup` | function | One Tab stop: arrow keys move between the buttons. |
| `ToggleButtonGroupContext` | value |  |
| `ToggleButtonGroupProps` | type |  |
| `ToggleButtonGroupRenderProps` | type |  |
| `ToggleButtonProps` | type |  |
| `ToggleButtonRenderProps` | type |  |
| `ToggleGroupStateContext` | value | The selection state the `ToggleButton`s of a group read; `null` outside a group. |
| `TokenField` | function | A text field whose committed values show as removable tokens: put a `TokenInput` in it, with a `Label`, a description `Text` and a `FieldError` as needed. |
| `TokenFieldProps` | type |  |
| `TokenFieldRenderProps` | type |  |
| `TokenInput` | function | The box of a `TokenField`: its tokens, then the text input, wrapping onto more rows as needed. |
| `TokenInputProps` | type |  |
| `TokenInputRenderProps` | type |  |
| `Toolbar` | function | Arrow keys move between the controls; Tab leaves the toolbar and returns to the last one. |
| `ToolbarContext` | value |  |
| `ToolbarProps` | type |  |
| `ToolbarRenderProps` | type |  |
| `Tooltip` | function | Stays open while the pointer is on it. |
| `TooltipContext` | value |  |
| `TooltipProps` | type |  |
| `TooltipRenderProps` | type |  |
| `TooltipTrigger` | function | Hover shows the tooltip after `delay`, keyboard focus at once; leave, blur, a press or Escape hide it. |
| `TooltipTriggerComponentProps` | type |  |
| `TooltipTriggerStateContext` | value |  |
| `Tree` | function | Right expands or steps into an item; Left collapses or steps to its parent (mirrored in RTL). |
| `TreeContext` | value |  |
| `TreeItem` | value | Describes a row (its `id` is the key) for the `Tree` to render; never mounted. |
| `TreeItemContent` | value | The first child of a `TreeItem`, rendered by the `Tree` as its row; never mounted itself. |
| `TreeItemContentProps` | type |  |
| `TreeItemProps` | type |  |
| `TreeItemRenderProps` | type |  |
| `TreeProps` | type |  |
| `TreeRenderProps` | type |  |
| `UIActionContext` | type |  |
| `UIActionHandler` | type |  |
| `UIChild` | type | Child values accepted by facade-owned components before JSX normalization. |
| `UIComponent` | type | Typed component authoring function for custom facade-owned components. |
| `UIElement` | type | Immutable element shape accepted by the facade's TSX and source APIs. |
| `UIViewport` | type | Host-neutral terminal viewport supplied to source renders. |
| `UseFieldProps` | type |  |
| `UseFocusRingProps` | type |  |
| `UseFocusableProps` | type |  |
| `UseHoverProps` | type |  |
| `UseKeyboardProps` | type |  |
| `UseLabelProps` | type |  |
| `UsePressProps` | type |  |
| `UseRenderPropsInput` | type |  |
| `VIRTUAL_FEED_DEFAULTS` | value |  |
| `ValidationBehavior` | type | How a field reports invalidity: `"native"` holds it back until the user commits (blur, Enter, submit) and blocks submit; `"aria"` shows it live and never blocks submit. |
| `VariantConfig` | type |  |
| `VariantProps` | type | The props of a component made with `variants`. |
| `VirtualCollection` | type |  |
| `VirtualCollectionOptions` | type |  |
| `VirtualFeed` | function | A chat-style transcript of any length. |
| `VirtualFeedAlign` | type |  |
| `VirtualFeedHandle` | type |  |
| `VirtualFeedProps` | type |  |
| `VirtualFeedVisibleRange` | type |  |
| `VirtualRows` | function | Spacers stand in for unmounted rows, so the container scrolls over the whole collection. |
| `VirtualRowsProps` | type |  |
| `Virtualizer` | function | Windows the collections below. |
| `VirtualizerContext` | value | What `Virtualizer` provides to the collection components below it; null renders every row. |
| `VirtualizerProps` | type |  |
| `accessibility` | value |  |
| `asCollectionItem` | function | For a wrapper that needs hooks and so cannot be expanded by `resolveCollectionChildren`: `Wrapper = asCollectionItem(Wrapper, ListBoxItem)` makes the builder read the wrapper's own props as `ListBoxItem` props. |
| `assessStyleContrast` | function | Takes `#rgb`, `#rrggbb` (with alpha), CSS named colors, `rgb()`, `hsl()`, `hwb()`, `lab()`, `lch()`, `oklab()`, `oklch()`, `color-mix()` in `srgb` or `oklab`, and terminal color literals such as `ansi16:red`: a bare name is the CSS color, as the engine draws it. |
| `assessThemeContrast` | function | Checks the color pairs of a theme of `--color-*` variables: text at 4.5 to 1, borders and focus rings at 3 to 1. |
| `cellHeight` | function |  |
| `chain` | function |  |
| `cn` | function | Joins class lists so that a later one wins over an earlier one wherever both set the same thing, whatever order the stylesheet has them in. |
| `compileKeymap` | function |  |
| `compileTailwindSnapshot` | function | Compiles the official stylesheet of `classes` (class strings; whitespace separates tokens) for the same `tailwind` options `run` takes, at build time, with the style records of those classes. |
| `componentThemeCss` | function |  |
| `createCapabilityInspection` | function |  |
| `createNativeVectorGraphicsEvidenceSource` | function | Image support comes only from the native output owner's current proof for the ledger's route: `unknown` while a proof runs, except that a route settled on cells stays `unsupported` until proven. |
| `createSourceScheduler` | function |  |
| `createSourceTransactionScheduler` | value |  |
| `createSytuiExternalEditorAdapter` | function | The handoff callback is caller-owned: SyTUI never spawns a process, opens a path, touches the network or mutates a file. |
| `createSytuiFailureDiagnostic` | function | Build an opt-in report from an already-adapted failure. |
| `createThemeCompiler` | function | Bind a frozen public theme to typed token and glyph helpers and `resolve`. |
| `cx` | function | Joins class values. |
| `defineConfig` | function | Type-check a `sytui.config.*` default export; returns its argument unchanged. |
| `defineKeymap` | function |  |
| `defineLocale` | function | Gives the built-in components words in `tag` ("fr", or "de-CH" for one region), replacing or adding to what they ship with. |
| `defineTheme` | function | Returns a validated, frozen copy of the theme that keeps its literal token and glyph names. |
| `detectEnvironment` | function | Detect the terminal environment from variables and, when given, the probe evidence of the running app. |
| `drawnRoute` | function | The route the app that owns `capabilities` draws on; null while no terminal session says. |
| `formatCanonicalKeySequence` | function |  |
| `formatCommandConflict` | function |  |
| `formatKeySequence` | function |  |
| `formatKeySignature` | function |  |
| `formatSytuiError` | function | Format a public or unknown failure without leaking raw diagnostics. |
| `glyph` | function | Mark a semantic glyph name, or create a Unicode/ASCII glyph value. |
| `isSytuiError` | function | Identify a public SyTUI error, including its serialized form. |
| `isSytuiFailureDiagnostic` | function |  |
| `markdownRenderedText` | function | The text of blocks as drawn: no markup characters, list markers and table rows kept. |
| `mergeProps` | function | Merges two prop bags, `b` over `a`: handlers chain (`a` first), `className` lists join with the later one winning, `style` objects merge, and for every other key `b` wins when it is defined. |
| `mergeRefs` | function |  |
| `parseKeySequence` | function |  |
| `parsePastedPaths` | function | The file paths a paste holds, as a terminal pastes a drag and drop: absolute paths or `file://` URLs separated by spaces or newlines, quoted or backslash-escaped. |
| `parseTailwindSnapshot` | function | Parses the JSON text `JSON.stringify(snapshot)` produced; throws when it is not a snapshot. |
| `provide` | function |  |
| `run` | function | Start one application and own the process boundary: signal handlers, fatal-failure cleanup and terminal restoration, per the default interrupt policy (override with `advanced.interrupts`). |
| `runSytuiTransaction` | function | Run one caller-owned action and return a rollback receipt after cleanup settles. |
| `styleContrastRatio` | function |  |
| `tailwindSnapshotKey` | function | The key a snapshot for `options` carries. |
| `terminalReplies` | function | The terminal's answers to the start-up questions of the app that owns `capabilities`. |
| `terminalSafe` | function | Text from outside the program made safe to write to the terminal yourself (`console.log`, `process.stdout.write`): every C0, DEL and C1 control except newline and tab is removed, so it cannot start an escape sequence, and so are direction controls and other characters that draw nothing, so the line reads as what it is. |
| `token` | function | Type a name as a theme token reference. |
| `unsupportedImageRecord` | function |  |
| `useAction` | function | Own an action handler for as long as the calling component is mounted. |
| `useApp` | function | The running application's controls. |
| `useCapabilities` | function | Terminal capability evidence of the running application. |
| `useClipboard` | function | Clipboard writes through the terminal of the running application. |
| `useContextProps` | function | Merges the props of the nearest slot context under the component's own: handlers chain, `className` concatenates, `style` merges, everything else the component sets wins. |
| `useDragAndDrop` | function | In-app drag and drop for `ListBox`, `GridList`, `Tree` and `Table` (React Aria's `useDragAndDrop` shape): pass the result as `dragAndDropHooks`. |
| `useEnvironment` | function | What the terminal environment is (SSH, multiplexer, terminal, graphics, keyboard, clipboard, notifications), each field with its confidence. |
| `useEvent` | function | A callback with a stable identity that always runs the latest `callback`. |
| `useField` | function | Slot ids join `aria-labelledby`/`aria-describedby` only while the slot is rendered. |
| `useFieldSlot` | function | Registers a rendered slot with its field; the id is `undefined` outside a field. |
| `useFilter` | function | Matching that follows the locale's collation: with the default `sensitivity: "base"` it ignores case and accents (`"é"` matches `"E"`), and it compares canonically equivalent text as equal. |
| `useFocusManager` | function | The nearest `FocusScope`'s manager, else one over the whole application. |
| `useFocusManagerRef` | function | A manager over the subtree of `root`; every walker returns null until it is attached. |
| `useFocusRequest` | function | Request keyboard focus for a node, such as the field a search result names. |
| `useFocusRing` | function | `isFocusVisible` is the host's modality (any key sets it, a pointer press clears it). |
| `useFocusable` | function | `focusableProps` carries `focusable`, so it works on elements that are not pressable. |
| `useHover` | function | A hover handler alone makes an element neither focusable nor pressable. |
| `useKeyboard` | function | `onKeyDown`/`onKeyUp` with React Aria propagation: a component handler owns the key it receives. |
| `useLabel` | function | `labelProps` go on a rendered label; `aria-labelledby` names the control over `aria-label`. |
| `useLocale` | function |  |
| `useNotify` | function | Desktop notifications through the terminal of the running application. |
| `usePixelLayout` | function | True where boxes stand at their CSS pixels: the application asked for `layout: "pixels"` and pixels draw its text. |
| `usePress` | function | Only a mouse press renders as pressed; a key press fires `onPressChange(true)` then `(false)` at once. |
| `useProgramStatusSupport` | function | Asks whether the terminal of the running application keeps program status (`OSC 7501`). |
| `useRenderContext` | function |  |
| `useRenderProps` | function |  |
| `useScrollPanelWidth` | function | The width in columns of the enclosing `ScrollPanel`'s content, `null` before its first layout and outside one. |
| `useSidebar` | function | Whether the sidebar is open, and how to open or close it. |
| `useSlottedContext` | function | `slot={null}` opts out of the context; an unknown slot name throws. |
| `useTerminalColors` | function | The app's `terminalColors`: asks the terminal for its own foreground, background and first sixteen palette colours. |
| `useTerminalProgress` | function | Progress on the tab or taskbar of the running application's terminal; `null` removes it. |
| `useTerminalTitle` | function | The terminal window title of the running application; `null` restores the person's own. |
| `useThemeScope` | function | The nearest provider's scope identity and update path (root scope 0 outside any provider). |
| `useVirtualCollection` | function | Half a page of overscan each way, more on the side the viewport is moving to. |
| `variants` | function | Class strings from named choices: `const badge = variants({ base, variants: { tone: {...} } })`, then `badge({ tone: "quiet", className })`. |

## @synthryn/sytui/starter

| Name | Kind | What it is |
| --- | --- | --- |
| `SytuiStarterError` | class | A deterministic, actionable failure from the starter generator. |
| `SytuiStarterErrorCode` | type |  |
| `SytuiStarterOptions` | type |  |
| `SytuiStarterResult` | type |  |
| `SytuiStarterTemplate` | type | An app to start from instead of the tabbed starter: a chat, a log viewer or a settings form. |
| `createSytuiStarter` | value | Familiar short alias for callers embedding the starter generator. |
| `generateSytuiStarter` | function | Generate a fresh TSX application without downloading packages or touching a non-empty directory. |
| `parseStarterTemplate` | function | `value` as a template name; refuses one the generator does not have. |

## @synthryn/sytui/testing

| Name | Kind | What it is |
| --- | --- | --- |
| `PointerAction` | type | `tap` presses and releases without moving there first, as a touch does; `drag` presses at the target, moves with the button held to `to` and releases there. |
| `PointerButton` | type |  |
| `PointerInput` | type |  |
| `PointerModifier` | type |  |
| `RenderOptions` | type |  |
| `RenderResult` | type |  |
| `RoleQueryOptions` | type |  |
| `Screen` | type |  |
| `ScrollFeel` | type | The clock and constants of the feel of scrolling; Rust applies them, tests inject their own. |
| `TerminalCell` | type |  |
| `TestHandle` | type | What a query found, usable as a `user` target. |
| `TestIdHandle` | type | An element found by its `data-testid`, with the boxes the last frame gave it. |
| `TextMatcher` | type | A string matches the whole trimmed text unless `exact` is false; a RegExp tests it. |
| `TextQueryOptions` | type |  |
| `User` | type | Simulated user input; every call resolves once the application has settled its frame. |
| `WaitForOptions` | type |  |
| `expectUsable` | function | Fail when a user could not use the screen: a control that Tab (with the arrow keys inside lists, menus, tabs, radio groups, toolbars, trees and grids) cannot reach, one that takes the focus off screen or looks the same with and without it, or a label that is cut off. |
| `render` | function | Mount a React tree on the direct path of a real native session behind scripted terminal streams, and return the queries and user events that drive it. |
| `waitFor` | function | Run `callback` until it returns without throwing, or rethrow its last error once `timeout` has passed. |

## @synthryn/sytui/testing/pixels

| Name | Kind | What it is |
| --- | --- | --- |
| `CaptureOptions` | type |  |
| `CaptureSession` | type |  |
| `CapturedImage` | type | An image on the screen, as the terminal shows it. |
| `CapturedScreen` | type |  |
| `PixelDifference` | type |  |
| `PixelGolden` | type | A screen as plain JSON, to store beside a test. |
| `PseudoTerminalModule` | type | The part of `node-pty` a capture uses. |
| `TerminalCell` | type |  |
| `capture` | function | Run the app module `entry`, which exports its component as `App`, and capture it. |
| `diffPixels` | function | The cells that differ, with no tolerance. |
| `pixelGolden` | function |  |
| `serveCapture` | function | The captured process's side: run the entry module and answer the commands of `capture`. |

## @synthryn/sytui/bundler

| Name | Kind | What it is |
| --- | --- | --- |
| `writeRuntimeAssets` | function | Makes a bundled application run from its output directory alone: copies SyTUI, this platform's native package and their dependencies into `outputDirectory/node_modules`. |

## @synthryn/sytui/lint

| Name | Kind | What it is |
| --- | --- | --- |
| `SytuiLintPlugin` | type |  |
| `SytuiLintThemeOptions` | type |  |
| `createPlugin` | function |  |
