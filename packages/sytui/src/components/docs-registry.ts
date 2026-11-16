import type { ComponentDoc, ComponentGroup } from "./shared/doc.ts";
import canvasDoc from "./canvas/canvas.doc.ts";
import chartDoc from "./chart/chart.doc.ts";
import imageDoc from "./image/image.doc.ts";
import terminalSurfaceDoc from "./terminal-surface/terminal-surface.doc.ts";
import autocompleteDoc from "./autocomplete/autocomplete.doc.ts";
import comboBoxDoc from "./combo-box/combo-box.doc.ts";
import breadcrumbDoc from "./breadcrumbs/breadcrumb.doc.ts";
import breadcrumbsDoc from "./breadcrumbs/breadcrumbs.doc.ts";
import disclosureGroupDoc from "./disclosure/disclosure-group.doc.ts";
import disclosurePanelDoc from "./disclosure/disclosure-panel.doc.ts";
import disclosureDoc from "./disclosure/disclosure.doc.ts";
import selectionIndicatorDoc from "./selection-indicator/selection-indicator.doc.ts";
import sharedElementDoc from "./shared-element-transition/shared-element.doc.ts";
import sharedElementTransitionDoc from "./shared-element-transition/shared-element-transition.doc.ts";
import tabListDoc from "./tabs/tab-list.doc.ts";
import tabPanelDoc from "./tabs/tab-panel.doc.ts";
import tabDoc from "./tabs/tab.doc.ts";
import tabsDoc from "./tabs/tabs.doc.ts";
import buttonDoc from "./button/button.doc.tsx";
import calendarDoc from "./calendar/calendar.doc.ts";
import checkboxGroupDoc from "./checkbox-group/checkbox-group.doc.ts";
import checkboxDoc from "./checkbox/checkbox.doc.tsx";
import colorAreaDoc from "./color-area/color-area.doc.ts";
import colorFieldDoc from "./color-field/color-field.doc.ts";
import colorPickerDoc from "./color-picker/color-picker.doc.ts";
import colorSliderDoc from "./color-slider/color-slider.doc.ts";
import colorSwatchPickerDoc from "./color-swatch-picker/color-swatch-picker.doc.ts";
import colorSwatchDoc from "./color-swatch/color-swatch.doc.ts";
import colorWheelDoc from "./color-wheel/color-wheel.doc.ts";
import dateFieldDoc from "./date-field/date-field.doc.ts";
import dateInputDoc from "./date-field/date-input.doc.ts";
import dateSegmentDoc from "./date-field/date-segment.doc.ts";
import datePickerDoc from "./date-picker/date-picker.doc.ts";
import dateRangePickerDoc from "./date-range-picker/date-range-picker.doc.ts";
import fieldErrorDoc from "./field-error/field-error.doc.ts";
import formDoc from "./form/form.doc.ts";
import gridListItemDoc from "./grid-list/grid-list-item.doc.ts";
import gridListDoc from "./grid-list/grid-list.doc.ts";
import groupDoc from "./group/group.doc.ts";
import headingDoc from "./heading/heading.doc.ts";
import keyboardDoc from "./keyboard/keyboard.doc.ts";
import labelDoc from "./label/label.doc.ts";
import linkDoc from "./link/link.doc.ts";
import listBoxItemDoc from "./list-box/list-box-item.doc.ts";
import listBoxSectionDoc from "./list-box/list-box-section.doc.ts";
import listBoxDoc from "./list-box/list-box.doc.ts";
import menuItemDoc from "./menu/menu-item.doc.ts";
import menuSectionDoc from "./menu/menu-section.doc.ts";
import menuTriggerDoc from "./menu/menu-trigger.doc.ts";
import menuDoc from "./menu/menu.doc.ts";
import submenuTriggerDoc from "./menu/submenu-trigger.doc.ts";
import meterDoc from "./meter/meter.doc.ts";
import numberFieldDoc from "./number-field/number-field.doc.ts";
import progressBarDoc from "./progress-bar/progress-bar.doc.ts";
import popoverDoc from "./popover/popover.doc.ts";
import rangeCalendarDoc from "./range-calendar/range-calendar.doc.ts";
import radioGroupDoc from "./radio-group/radio-group.doc.ts";
import radioDoc from "./radio-group/radio.doc.ts";
import searchFieldDoc from "./search-field/search-field.doc.ts";
import selectValueDoc from "./select/select-value.doc.ts";
import selectDoc from "./select/select.doc.ts";
import separatorDoc from "./separator/separator.doc.ts";
import sliderDoc from "./slider/slider.doc.ts";
import switchDoc from "./switch/switch.doc.ts";
import cellDoc from "./table/cell.doc.ts";
import columnDoc from "./table/column.doc.ts";
import rowDoc from "./table/row.doc.ts";
import tableBodyDoc from "./table/table-body.doc.ts";
import tableHeaderDoc from "./table/table-header.doc.ts";
import tableDoc from "./table/table.doc.ts";
import tagGroupDoc from "./tag-group/tag-group.doc.ts";
import tagListDoc from "./tag-group/tag-list.doc.ts";
import tagDoc from "./tag-group/tag.doc.ts";
import textAreaDoc from "./text-area/text-area.doc.ts";
import inputDoc from "./text-field/input.doc.ts";
import textFieldDoc from "./text-field/text-field.doc.tsx";
import textDoc from "./text/text.doc.ts";
import timeFieldDoc from "./time-field/time-field.doc.ts";
import toggleButtonGroupDoc from "./toggle-button-group/toggle-button-group.doc.ts";
import toggleButtonDoc from "./toggle-button/toggle-button.doc.ts";
import toolbarDoc from "./toolbar/toolbar.doc.ts";
import dialogDoc from "./dialog/dialog.doc.ts";
import dropIndicatorDoc from "./shared/dnd/drop-indicator.doc.ts";
import modalDoc from "./modal/modal.doc.ts";
import modalOverlayDoc from "./modal/modal-overlay.doc.ts";
import dialogTriggerDoc from "./popover/dialog-trigger.doc.ts";
import sheetDoc from "./sheet/sheet.doc.ts";
import toastRegionDoc from "./toast/toast-region.doc.ts";
import toastDoc from "./toast/toast.doc.ts";
import tooltipTriggerDoc from "./tooltip/tooltip-trigger.doc.ts";
import tooltipDoc from "./tooltip/tooltip.doc.ts";
import treeItemContentDoc from "./tree/tree-item-content.doc.ts";
import treeItemDoc from "./tree/tree-item.doc.ts";
import treeDoc from "./tree/tree.doc.ts";

/** The order the showcase sidebar lists groups in; one entry per `ComponentGroup`. */
export const GROUP_ORDER: readonly ComponentGroup[] = [
  "Actions",
  "Selection",
  "Navigation",
  "Forms",
  "Text input",
  "Number",
  "Date and time",
  "Color",
  "Status",
  "Media",
  "Typography",
  "Layout",
];

/** Every component's doc module, in group then name order: the showcase renders its pages from this list. */
export const COMPONENT_DOCS: readonly ComponentDoc[] = [
  buttonDoc,
  calendarDoc,
  checkboxGroupDoc,
  checkboxDoc,
  colorAreaDoc,
  colorFieldDoc,
  colorPickerDoc,
  colorSliderDoc,
  colorSwatchPickerDoc,
  colorSwatchDoc,
  colorWheelDoc,
  dateFieldDoc,
  dateInputDoc,
  dateSegmentDoc,
  datePickerDoc,
  dateRangePickerDoc,
  fieldErrorDoc,
  formDoc,
  gridListDoc,
  gridListItemDoc,
  groupDoc,
  headingDoc,
  keyboardDoc,
  labelDoc,
  linkDoc,
  listBoxDoc,
  listBoxItemDoc,
  listBoxSectionDoc,
  meterDoc,
  numberFieldDoc,
  progressBarDoc,
  rangeCalendarDoc,
  radioGroupDoc,
  radioDoc,
  searchFieldDoc,
  separatorDoc,
  sliderDoc,
  switchDoc,
  tagGroupDoc,
  tagListDoc,
  tagDoc,
  textAreaDoc,
  inputDoc,
  textFieldDoc,
  textDoc,
  timeFieldDoc,
  toggleButtonGroupDoc,
  toggleButtonDoc,
  popoverDoc,
  selectDoc,
  comboBoxDoc,
  autocompleteDoc,
  selectValueDoc,
  menuDoc,
  menuItemDoc,
  menuSectionDoc,
  menuTriggerDoc,
  submenuTriggerDoc,
  toolbarDoc,
  breadcrumbDoc,
  breadcrumbsDoc,
  disclosureGroupDoc,
  disclosurePanelDoc,
  disclosureDoc,
  tabListDoc,
  tabPanelDoc,
  tabDoc,
  tabsDoc,
  dialogDoc,
  modalDoc,
  modalOverlayDoc,
  dialogTriggerDoc,
  sheetDoc,
  toastRegionDoc,
  toastDoc,
  tooltipTriggerDoc,
  tooltipDoc,
  treeDoc,
  treeItemDoc,
  treeItemContentDoc,
  tableDoc,
  tableHeaderDoc,
  columnDoc,
  tableBodyDoc,
  rowDoc,
  cellDoc,
  dropIndicatorDoc,
  selectionIndicatorDoc,
  sharedElementDoc,
  sharedElementTransitionDoc,
  canvasDoc,
  chartDoc,
  imageDoc,
  terminalSurfaceDoc,
].toSorted(
  (a, b) =>
    GROUP_ORDER.indexOf(a.group) - GROUP_ORDER.indexOf(b.group) || a.name.localeCompare(b.name),
);
