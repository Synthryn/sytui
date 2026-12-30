import type { ComponentDoc, ComponentGroup } from "./shared/doc.ts";
import { AXES } from "./axes/index.ts";
import { withImports } from "./shared/imports.ts";
import virtualFeedDoc from "./virtual-feed/virtual-feed.doc.tsx";
import canvasDoc from "./canvas/canvas.doc.tsx";
import chartDoc from "./chart/chart.doc.tsx";
import imageDoc from "./image/image.doc.tsx";
import terminalSurfaceDoc from "./terminal-surface/terminal-surface.doc.tsx";
import autocompleteDoc from "./autocomplete/autocomplete.doc.tsx";
import comboBoxDoc from "./combo-box/combo-box.doc.tsx";
import breadcrumbDoc from "./breadcrumbs/breadcrumb.doc.tsx";
import breadcrumbsDoc from "./breadcrumbs/breadcrumbs.doc.tsx";
import disclosureGroupDoc from "./disclosure/disclosure-group.doc.tsx";
import disclosurePanelDoc from "./disclosure/disclosure-panel.doc.tsx";
import disclosureDoc from "./disclosure/disclosure.doc.tsx";
import selectionIndicatorDoc from "./selection-indicator/selection-indicator.doc.tsx";
import sharedElementDoc from "./shared-element-transition/shared-element.doc.tsx";
import sharedElementTransitionDoc from "./shared-element-transition/shared-element-transition.doc.tsx";
import tabListDoc from "./tabs/tab-list.doc.tsx";
import tabPanelDoc from "./tabs/tab-panel.doc.tsx";
import tabDoc from "./tabs/tab.doc.tsx";
import tabsDoc from "./tabs/tabs.doc.tsx";
import badgeDoc from "./badge/badge.doc.tsx";
import cardDoc from "./card/card.doc.tsx";
import iconDoc from "./icon/icon.doc.tsx";
import buttonDoc from "./button/button.doc.tsx";
import calendarDoc from "./calendar/calendar.doc.tsx";
import checkboxGroupDoc from "./checkbox-group/checkbox-group.doc.tsx";
import checkboxDoc from "./checkbox/checkbox.doc.tsx";
import colorAreaDoc from "./color-area/color-area.doc.tsx";
import colorFieldDoc from "./color-field/color-field.doc.tsx";
import colorPickerDoc from "./color-picker/color-picker.doc.tsx";
import colorSliderDoc from "./color-slider/color-slider.doc.tsx";
import colorSwatchPickerDoc from "./color-swatch-picker/color-swatch-picker.doc.tsx";
import colorSwatchDoc from "./color-swatch/color-swatch.doc.tsx";
import dateFieldDoc from "./date-field/date-field.doc.tsx";
import dateInputDoc from "./date-field/date-input.doc.tsx";
import dateSegmentDoc from "./date-field/date-segment.doc.tsx";
import datePickerDoc from "./date-picker/date-picker.doc.tsx";
import dateRangePickerDoc from "./date-range-picker/date-range-picker.doc.tsx";
import fieldErrorDoc from "./field-error/field-error.doc.tsx";
import formDoc from "./form/form.doc.tsx";
import gridListItemDoc from "./grid-list/grid-list-item.doc.tsx";
import gridListDoc from "./grid-list/grid-list.doc.tsx";
import groupDoc from "./group/group.doc.tsx";
import codeBlockDoc from "./code-block/code-block.doc.tsx";
import commandPaletteDoc from "./command-palette/command-palette.doc.tsx";
import diffViewDoc from "./diff-view/diff-view.doc.tsx";
import headingDoc from "./heading/heading.doc.tsx";
import keyboardDoc from "./keyboard/keyboard.doc.tsx";
import markdownDoc from "./markdown/markdown.doc.tsx";
import labelDoc from "./label/label.doc.tsx";
import linkDoc from "./link/link.doc.tsx";
import listBoxItemDoc from "./list-box/list-box-item.doc.tsx";
import listBoxSectionDoc from "./list-box/list-box-section.doc.tsx";
import listBoxDoc from "./list-box/list-box.doc.tsx";
import contextMenuTriggerDoc from "./menu/context-menu-trigger.doc.tsx";
import resizableHandleDoc from "./resizable-panes/resizable-handle.doc.tsx";
import sidebarItemDoc from "./sidebar/sidebar-item.doc.tsx";
import sidebarTriggerDoc from "./sidebar/sidebar-trigger.doc.tsx";
import menuItemDoc from "./menu/menu-item.doc.tsx";
import menuSectionDoc from "./menu/menu-section.doc.tsx";
import menuTriggerDoc from "./menu/menu-trigger.doc.tsx";
import menuDoc from "./menu/menu.doc.tsx";
import submenuTriggerDoc from "./menu/submenu-trigger.doc.tsx";
import meterDoc from "./meter/meter.doc.tsx";
import numberFieldDoc from "./number-field/number-field.doc.tsx";
import scrollPanelDoc from "./scroll-panel/scroll-panel.doc.tsx";
import skeletonDoc from "./skeleton/skeleton.doc.tsx";
import spinnerDoc from "./spinner/spinner.doc.tsx";
import errorBoundaryDoc from "./error-boundary/error-boundary.doc.tsx";
import progressBarDoc from "./progress-bar/progress-bar.doc.tsx";
import popoverDoc from "./popover/popover.doc.tsx";
import rangeCalendarDoc from "./range-calendar/range-calendar.doc.tsx";
import radioGroupDoc from "./radio-group/radio-group.doc.tsx";
import radioDoc from "./radio-group/radio.doc.tsx";
import searchFieldDoc from "./search-field/search-field.doc.tsx";
import selectValueDoc from "./select/select-value.doc.tsx";
import selectDoc from "./select/select.doc.tsx";
import separatorDoc from "./separator/separator.doc.tsx";
import sliderDoc from "./slider/slider.doc.tsx";
import switchDoc from "./switch/switch.doc.tsx";
import cellDoc from "./table/cell.doc.tsx";
import columnDoc from "./table/column.doc.tsx";
import rowDoc from "./table/row.doc.tsx";
import tableBodyDoc from "./table/table-body.doc.tsx";
import tableHeaderDoc from "./table/table-header.doc.tsx";
import tableDoc from "./table/table.doc.tsx";
import tagGroupDoc from "./tag-group/tag-group.doc.tsx";
import tagListDoc from "./tag-group/tag-list.doc.tsx";
import tagDoc from "./tag-group/tag.doc.tsx";
import textAreaDoc from "./text-area/text-area.doc.tsx";
import inputDoc from "./text-field/input.doc.tsx";
import textFieldDoc from "./text-field/text-field.doc.tsx";
import textDoc from "./text/text.doc.tsx";
import timeFieldDoc from "./time-field/time-field.doc.tsx";
import toggleButtonGroupDoc from "./toggle-button-group/toggle-button-group.doc.tsx";
import toggleButtonDoc from "./toggle-button/toggle-button.doc.tsx";
import toolbarDoc from "./toolbar/toolbar.doc.tsx";
import dialogDoc from "./dialog/dialog.doc.tsx";
import dropIndicatorDoc from "./shared/dnd/drop-indicator.doc.tsx";
import modalDoc from "./modal/modal.doc.tsx";
import modalOverlayDoc from "./modal/modal-overlay.doc.tsx";
import dialogTriggerDoc from "./popover/dialog-trigger.doc.tsx";
import sheetDoc from "./sheet/sheet.doc.tsx";
import chipDoc from "./chip/chip.doc.tsx";
import noticeDoc from "./notice/notice.doc.tsx";
import emptyStateDoc from "./empty-state/empty-state.doc.tsx";
import resizablePanesDoc from "./resizable-panes/resizable-panes.doc.tsx";
import sidebarDoc from "./sidebar/sidebar.doc.tsx";
import tokenFieldDoc from "./token-field/token-field.doc.tsx";
import tokenInputDoc from "./token-field/token-input.doc.tsx";
import hoverCardDoc from "./hover-card/hover-card.doc.tsx";
import hoverCardTriggerDoc from "./hover-card/hover-card-trigger.doc.tsx";
import paginationDoc from "./pagination/pagination.doc.tsx";
import toastRegionDoc from "./toast/toast-region.doc.tsx";
import toastDoc from "./toast/toast.doc.tsx";
import tooltipTriggerDoc from "./tooltip/tooltip-trigger.doc.tsx";
import tooltipDoc from "./tooltip/tooltip.doc.tsx";
import treeItemContentDoc from "./tree/tree-item-content.doc.tsx";
import treeItemDoc from "./tree/tree-item.doc.tsx";
import treeDoc from "./tree/tree.doc.tsx";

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

/** A page and the sub-components it documents as sections, so one sidebar entry covers the whole family. */
const withParts = (page: ComponentDoc, ...parts: ComponentDoc[]): ComponentDoc => ({
  ...page,
  parts,
});

/** A page or part with its grid, unless it declares its own. */
function withAxes(doc: ComponentDoc): ComponentDoc {
  const axes = doc.axes ?? AXES[doc.slug];
  return {
    ...doc,
    ...(axes === undefined ? {} : { axes }),
    ...(doc.parts === undefined ? {} : { parts: doc.parts.map(withAxes) }),
  };
}

/** One page per component family, in group then name order: the showcase renders its pages from this list. */
export const COMPONENT_DOCS: readonly ComponentDoc[] = [
  badgeDoc,
  buttonDoc,
  calendarDoc,
  withParts(checkboxDoc, checkboxGroupDoc),
  colorAreaDoc,
  colorFieldDoc,
  colorPickerDoc,
  colorSliderDoc,
  colorSwatchPickerDoc,
  colorSwatchDoc,
  withParts(dateFieldDoc, dateInputDoc, dateSegmentDoc),
  datePickerDoc,
  dateRangePickerDoc,
  fieldErrorDoc,
  formDoc,
  withParts(gridListDoc, gridListItemDoc),
  groupDoc,
  cardDoc,
  codeBlockDoc,
  commandPaletteDoc,
  diffViewDoc,
  headingDoc,
  keyboardDoc,
  markdownDoc,
  iconDoc,
  labelDoc,
  linkDoc,
  withParts(listBoxDoc, listBoxItemDoc, listBoxSectionDoc, dropIndicatorDoc),
  meterDoc,
  numberFieldDoc,
  progressBarDoc,
  scrollPanelDoc,
  skeletonDoc,
  spinnerDoc,
  errorBoundaryDoc,
  rangeCalendarDoc,
  withParts(radioGroupDoc, radioDoc),
  searchFieldDoc,
  separatorDoc,
  sliderDoc,
  switchDoc,
  withParts(tagGroupDoc, tagListDoc, tagDoc),
  textAreaDoc,
  withParts(textFieldDoc, inputDoc),
  textDoc,
  timeFieldDoc,
  withParts(toggleButtonDoc, toggleButtonGroupDoc),
  popoverDoc,
  withParts(selectDoc, selectValueDoc),
  comboBoxDoc,
  autocompleteDoc,
  withParts(
    menuDoc,
    menuTriggerDoc,
    contextMenuTriggerDoc,
    menuItemDoc,
    menuSectionDoc,
    submenuTriggerDoc,
  ),
  toolbarDoc,
  withParts(breadcrumbsDoc, breadcrumbDoc),
  withParts(disclosureDoc, disclosureGroupDoc, disclosurePanelDoc),
  withParts(tabsDoc, tabListDoc, tabDoc, tabPanelDoc),
  withParts(dialogDoc, dialogTriggerDoc, modalDoc, modalOverlayDoc),
  sheetDoc,
  withParts(toastDoc, toastRegionDoc),
  withParts(tooltipDoc, tooltipTriggerDoc),
  withParts(treeDoc, treeItemDoc, treeItemContentDoc),
  withParts(tableDoc, tableHeaderDoc, columnDoc, tableBodyDoc, rowDoc, cellDoc),
  chipDoc,
  noticeDoc,
  emptyStateDoc,
  withParts(resizablePanesDoc, resizableHandleDoc),
  withParts(sidebarDoc, sidebarItemDoc, sidebarTriggerDoc),
  withParts(tokenFieldDoc, tokenInputDoc),
  withParts(hoverCardDoc, hoverCardTriggerDoc),
  paginationDoc,
  selectionIndicatorDoc,
  withParts(sharedElementTransitionDoc, sharedElementDoc),
  virtualFeedDoc,
  canvasDoc,
  chartDoc,
  imageDoc,
  terminalSurfaceDoc,
]
  .toSorted(
    (a, b) =>
      GROUP_ORDER.indexOf(a.group) - GROUP_ORDER.indexOf(b.group) || a.name.localeCompare(b.name),
  )
  .map(withAxes)
  .map(withImports);

/** Every doc module: each page followed by the parts it owns. */
export const ALL_COMPONENT_DOCS: readonly ComponentDoc[] = COMPONENT_DOCS.flatMap((page) => [
  page,
  ...(page.parts ?? []),
]);
