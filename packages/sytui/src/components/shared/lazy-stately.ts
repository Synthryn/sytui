import { createRequire } from "node:module";
import type * as DateLibraryModule from "@internationalized/date";
import type { CalendarDate, DayOfWeek } from "@internationalized/date";
import type * as StatelyModule from "react-stately";
import type * as StatelyColorModule from "react-stately/Color";
import type * as FormValidationModule from "react-stately/private/form/useFormValidationState";

/**
 * The state hooks and helpers of `react-stately` and `@internationalized/date`, loaded when a
 * component first calls them. Importing the package entry then costs only the components an app
 * renders: the two libraries span hundreds of modules, and most apps use few of their hooks.
 *
 * `require` is the only synchronous loader a hook call can use. Every use of these libraries goes
 * through this module, so the app holds one copy of them (React contexts included).
 */
interface Modules {
  "@internationalized/date": typeof DateLibraryModule;
  "react-stately/Color": typeof StatelyColorModule;
  "react-stately/private/form/useFormValidationState": typeof FormValidationModule;
}

const load: <Specifier extends keyof Modules>(specifier: Specifier) => Modules[Specifier] =
  createRequire(import.meta.url);

/** `make` once, on the first call: a hook runs on every render, a `require` per call would not be free. */
function once<Value>(make: () => Value): () => Value {
  let value: Value | undefined;
  return () => (value ??= make());
}

/** Hooks without an entry of their own, and the sibling entry that also exports them; every other hook has its own `react-stately/<hook>` entry. */
const PRIVATE_ENTRY: Partial<Record<keyof typeof StatelyModule, string>> = {
  useColorChannelFieldState: "useColorFieldState",
  useSubmenuTriggerState: "useMenuTriggerState",
};
const loadHook: (specifier: string) => typeof StatelyModule = createRequire(import.meta.url);
const hookModules = new Map<string, typeof StatelyModule>();

/**
 * The module of one hook. The package index requires every hook module (calendar, colour, date
 * pickers and their date library), which costs far more than the one hook an app needs.
 */
function stately<Name extends keyof typeof StatelyModule>(
  name: Name,
): Pick<typeof StatelyModule, Name> {
  let module = hookModules.get(name);
  if (module === undefined) {
    module = loadHook(`react-stately/${PRIVATE_ENTRY[name] ?? name}`);
    hookModules.set(name, module);
  }
  return module;
}
const statelyColor = once(() => load("react-stately/Color"));
const dateLibrary = once(() => load("@internationalized/date"));
const formValidation = once(() => load("react-stately/private/form/useFormValidationState"));

export type {
  CalendarProps,
  CalendarState,
  DateValue,
  PageBehavior,
} from "react-stately/useCalendarState";
export type { ColorAreaState } from "react-stately/useColorAreaState";
export type { ColorPickerState } from "react-stately/useColorPickerState";
export type { ColorSliderState } from "react-stately/useColorSliderState";
export type { DateFieldProps, DateFieldState } from "react-stately/useDateFieldState";
export type { DatePickerState, DatePickerStateOptions } from "react-stately/useDatePickerState";
export type {
  DateRangePickerState,
  DateRangePickerStateOptions,
} from "react-stately/useDateRangePickerState";
export type { RangeCalendarProps, RangeCalendarState } from "react-stately/useRangeCalendarState";
export type { SliderState } from "react-stately/useSliderState";
export type { TimeFieldState, TimePickerProps, TimeValue } from "react-stately/useTimeFieldState";
export type { ToggleGroupState } from "react-stately/useToggleGroupState";
export type { Color, ColorChannel, ColorSpace } from "react-stately/Color";

export const useCalendarState: (typeof StatelyModule)["useCalendarState"] = (...args) =>
  stately("useCalendarState").useCalendarState(...args);
export const useCheckboxGroupState: (typeof StatelyModule)["useCheckboxGroupState"] = (...args) =>
  stately("useCheckboxGroupState").useCheckboxGroupState(...args);
export const useColorAreaState: (typeof StatelyModule)["useColorAreaState"] = (...args) =>
  stately("useColorAreaState").useColorAreaState(...args);
export const useColorChannelFieldState: (typeof StatelyModule)["useColorChannelFieldState"] = (
  ...args
) => stately("useColorChannelFieldState").useColorChannelFieldState(...args);
export const useColorFieldState: (typeof StatelyModule)["useColorFieldState"] = (...args) =>
  stately("useColorFieldState").useColorFieldState(...args);
export const useColorPickerState: (typeof StatelyModule)["useColorPickerState"] = (...args) =>
  stately("useColorPickerState").useColorPickerState(...args);
export const useColorSliderState: (typeof StatelyModule)["useColorSliderState"] = (...args) =>
  stately("useColorSliderState").useColorSliderState(...args);
export const useComboBoxState: (typeof StatelyModule)["useComboBoxState"] = (...args) =>
  stately("useComboBoxState").useComboBoxState(...args);
export const useDateFieldState: (typeof StatelyModule)["useDateFieldState"] = (...args) =>
  stately("useDateFieldState").useDateFieldState(...args);
export const useDatePickerState: (typeof StatelyModule)["useDatePickerState"] = (...args) =>
  stately("useDatePickerState").useDatePickerState(...args);
export const useDateRangePickerState: (typeof StatelyModule)["useDateRangePickerState"] = (
  ...args
) => stately("useDateRangePickerState").useDateRangePickerState(...args);
export const useDisclosureGroupState: (typeof StatelyModule)["useDisclosureGroupState"] = (
  ...args
) => stately("useDisclosureGroupState").useDisclosureGroupState(...args);
export const useDisclosureState: (typeof StatelyModule)["useDisclosureState"] = (...args) =>
  stately("useDisclosureState").useDisclosureState(...args);
export const useListState: (typeof StatelyModule)["useListState"] = (...args) =>
  stately("useListState").useListState(...args);
export const useMenuTriggerState: (typeof StatelyModule)["useMenuTriggerState"] = (...args) =>
  stately("useMenuTriggerState").useMenuTriggerState(...args);
export const useNumberFieldState: (typeof StatelyModule)["useNumberFieldState"] = (...args) =>
  stately("useNumberFieldState").useNumberFieldState(...args);
export const useOverlayTriggerState: (typeof StatelyModule)["useOverlayTriggerState"] = (...args) =>
  stately("useOverlayTriggerState").useOverlayTriggerState(...args);
export const useRadioGroupState: (typeof StatelyModule)["useRadioGroupState"] = (...args) =>
  stately("useRadioGroupState").useRadioGroupState(...args);
export const useRangeCalendarState: (typeof StatelyModule)["useRangeCalendarState"] = (...args) =>
  stately("useRangeCalendarState").useRangeCalendarState(...args);
export const useSelectState: (typeof StatelyModule)["useSelectState"] = (...args) =>
  stately("useSelectState").useSelectState(...args);
export const useSliderState: (typeof StatelyModule)["useSliderState"] = (...args) =>
  stately("useSliderState").useSliderState(...args);
export const useSubmenuTriggerState: (typeof StatelyModule)["useSubmenuTriggerState"] = (...args) =>
  stately("useSubmenuTriggerState").useSubmenuTriggerState(...args);
export const useTabListState: (typeof StatelyModule)["useTabListState"] = (...args) =>
  stately("useTabListState").useTabListState(...args);
export const useTableState: (typeof StatelyModule)["useTableState"] = (...args) =>
  stately("useTableState").useTableState(...args);
export const useTimeFieldState: (typeof StatelyModule)["useTimeFieldState"] = (...args) =>
  stately("useTimeFieldState").useTimeFieldState(...args);
export const useToggleGroupState: (typeof StatelyModule)["useToggleGroupState"] = (...args) =>
  stately("useToggleGroupState").useToggleGroupState(...args);
export const useToggleState: (typeof StatelyModule)["useToggleState"] = (...args) =>
  stately("useToggleState").useToggleState(...args);
export const useTooltipTriggerState: (typeof StatelyModule)["useTooltipTriggerState"] = (...args) =>
  stately("useTooltipTriggerState").useTooltipTriggerState(...args);
export const useTreeState: (typeof StatelyModule)["useTreeState"] = (...args) =>
  stately("useTreeState").useTreeState(...args);
export const parseColor: Modules["react-stately/Color"]["parseColor"] = (...args) =>
  statelyColor().parseColor(...args);

/** The React context carrying a `Form`'s server errors to its fields. */
export function formValidationContext(): Modules["react-stately/private/form/useFormValidationState"]["FormValidationContext"] {
  return formValidation().FormValidationContext;
}

/** `@internationalized/date`, loaded on first use. */
export function endOfMonth(date: CalendarDate): CalendarDate {
  return dateLibrary().endOfMonth(date);
}
export function endOfWeek(
  date: CalendarDate,
  locale: string,
  firstDayOfWeek?: DayOfWeek,
): CalendarDate {
  return dateLibrary().endOfWeek(date, locale, firstDayOfWeek);
}
export function startOfWeek(
  date: CalendarDate,
  locale: string,
  firstDayOfWeek?: DayOfWeek,
): CalendarDate {
  return dateLibrary().startOfWeek(date, locale, firstDayOfWeek);
}
export const createCalendar: Modules["@internationalized/date"]["createCalendar"] = (...args) =>
  dateLibrary().createCalendar(...args);
export const isSameDay: Modules["@internationalized/date"]["isSameDay"] = (...args) =>
  dateLibrary().isSameDay(...args);
export const isSameMonth: Modules["@internationalized/date"]["isSameMonth"] = (...args) =>
  dateLibrary().isSameMonth(...args);
export const today: Modules["@internationalized/date"]["today"] = (...args) =>
  dateLibrary().today(...args);

/** A `DateFormatter` (the class is not importable ahead of its first use). */
export function newDateFormatter(
  ...args: ConstructorParameters<Modules["@internationalized/date"]["DateFormatter"]>
): InstanceType<Modules["@internationalized/date"]["DateFormatter"]> {
  return new (dateLibrary().DateFormatter)(...args);
}

/** A `CalendarDate` (the class is not importable ahead of its first use). */
export function newCalendarDate(
  ...args: ConstructorParameters<Modules["@internationalized/date"]["CalendarDate"]>
): InstanceType<Modules["@internationalized/date"]["CalendarDate"]> {
  return new (dateLibrary().CalendarDate)(...args);
}
