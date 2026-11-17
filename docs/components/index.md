# Components

One page per component: description, example source, props and accessibility. Pages are generated from the component doc modules; the showcase (`npm run showcase`) shows each component live.

## Actions

- [Button](button.md): A pressable control activated by Enter, Space or a click.
- [Link](link.md): A pressable link activated by Enter or a click, never by Space.
- [Menu](menu.md): A list of commands that runs an item's action or selects it, then closes.
- [ToggleButton](toggle-button.md): A button that switches between selected and not selected on press, alone or inside a ToggleButtonGroup.
- [Toolbar](toolbar.md): Groups controls into one toolbar.

## Selection

- [Checkbox](checkbox.md): A box that is on, off or mixed, toggled by Space or a click.
- [GridList](grid-list.md): A list of rows that can hold buttons and a selection checkbox.
- [ListBox](list-box.md): A list of options with keyboard navigation, typeahead and single or multiple selection.
- [RadioGroup](radio-group.md): Owns which of its radios is selected and is one Tab stop.
- [Select](select.md): A labelled choice of one option from a popup list.
- [SelectionIndicator](selection-indicator.md): A mark inside a Tab, ToggleButton or Radio that shows only while that item is selected and glides to the next one when the selection moves.
- [Switch](switch.md): A setting that is on or off and takes effect at once, flipped by Space or a click.
- [Table](table.md): A grid of rows and columns with sortable headers, row selection and a header that stays on top.
- [TagGroup](tag-group.md): A labelled group of tags that can be selected and removed.
- [Tree](tree.md): A hierarchy of rows that expand and collapse, with typeahead and single or multiple selection.

## Navigation

- [Breadcrumbs](breadcrumbs.md): The trail of steps that leads to the current page.
- [Tabs](tabs.md): A list of tabs and the panel of the selected one.

## Forms

- [FieldError](field-error.md): The error of an invalid field, announced politely and linked to the control.
- [Form](form.md): Groups fields: Enter in a text field submits it, native validation blocks an invalid submit, and server errors reach the fields by name.
- [Label](label.md): The visible name of a field.

## Text input

- [Autocomplete](autocomplete.md): A text input that filters a ListBox or Menu beside it and drives it with a virtual focus: the arrow keys move through the items while focus stays in the input.
- [ComboBox](combo-box.md): A text input with a popup list of suggestions: typing filters the options and the arrow keys move a virtual focus through them while focus stays in the input.
- [SearchField](search-field.md): A text field for queries: Escape clears it, Enter submits it and a Button inside it empties it.
- [TextArea](text-area.md): A multi-line text input for a TextField: Enter inserts a newline and Up and Down move the caret between lines.
- [TextField](text-field.md): A labelled single-line text entry that composes Label, Input, a description and FieldError.

## Number

- [NumberField](number-field.md): A text field for a number, parsed and formatted by locale, with step buttons and arrow-key stepping.
- [Slider](slider.md): Picks a number or a range by dragging a thumb along a track or stepping it with the keys.

## Date and time

- [Calendar](calendar.md): A month of days to pick one from, with previous and next buttons, a heading and a grid of cells.
- [DateField](date-field.md): A date, and optionally a time, typed in segments in the order of the locale.
- [DatePicker](date-picker.md): A date, and optionally a time, typed in segments or picked from a calendar popover.
- [DateRangePicker](date-range-picker.md): A span of dates typed in a start and an end input or chosen from a range calendar popover.
- [RangeCalendar](range-calendar.md): A calendar that selects a span of dates: the first press anchors the range and the second ends it, with the days in between shown while the focus or the pointer moves.
- [TimeField](time-field.md): A time typed in segments: hour, minute, optionally seconds, and AM/PM on a 12-hour clock.

## Color

- [ColorArea](color-area.md): Changes two channels of a colour at once on a plane painted with their gradient (smooth on Kitty graphics, one colour per cell otherwise).
- [ColorField](color-field.md): A text field for a colour: a hex field by default, or a number field for one channel with `channel`.
- [ColorPicker](color-picker.md): Shares one colour among the colour parts below it, so a swatch, slider, area, field or swatch picker shows it and changes it without wiring.
- [ColorSlider](color-slider.md): Changes one channel of a colour along a track painted with that channel's gradient, one colour per cell.
- [ColorSwatch](color-swatch.md): A block filled with one colour, named for a screen reader by the colour's own name.
- [ColorSwatchPicker](color-swatch-picker.md): A single choice among colour swatches.

## Status

- [Meter](meter.md): Shows a quantity within a known range, such as disk use or battery, as a cell-accurate track with its value text.
- [ProgressBar](progress-bar.md): Shows how far a task has come, as a cell-accurate track with its value text.
- [Toast](toast.md): One notification in a ToastRegion: an alert named by its title text.

## Media

- [Canvas](canvas.md): Vector shapes in a box of terminal cells: anti-aliased pixels on a Kitty graphics terminal, author text everywhere else.
- [Chart](chart.md): Bars, lines or areas as text rows, a cell plot, or a vector canvas on Kitty graphics terminals.
- [Image](image.md): A PNG or JPEG in a box of terminal cells: pixels on a Kitty graphics terminal, author text everywhere else.
- [TerminalSurface](terminal-surface.md): Shows a child terminal's cell frame, with its colors and attributes, as rows of text in a native custom surface.

## Typography

- [Heading](heading.md): A heading-role text whose props a parent such as a dialog can supply through HeadingContext.
- [Keyboard](keyboard.md): A key legend such as Ctrl+K, drawn as a keycap.
- [Text](text.md): Themed text.

## Layout

- [Dialog](dialog.md): The content of a modal or popover: a dialog named by its title heading.
- [Disclosure](disclosure.md): A trigger and a panel it expands and collapses.
- [Group](group.md): Lays out related controls as one group and exposes hover and focus-within for styling.
- [Popover](popover.md): An overlay anchored to a trigger that flips at the viewport edge and dismisses on Escape or a press outside.
- [Separator](separator.md): A rule between groups of content, horizontal or vertical.
- [SharedElementTransition](shared-element-transition.md): Scopes the SharedElements inside it: one that leaves while a same-named one arrives hands over its place.
- [Sheet](sheet.md): A modal panel docked to one edge of the viewport.
- [Tooltip](tooltip.md): A short description anchored to its trigger, shown on hover or keyboard focus.
