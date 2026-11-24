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
  "react-stately": typeof StatelyModule;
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

const stately = once(() => load("react-stately"));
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

export const useCalendarState: Modules["react-stately"]["useCalendarState"] = (...args) =>
  stately().useCalendarState(...args);
export const useCheckboxGroupState: Modules["react-stately"]["useCheckboxGroupState"] = (...args) =>
  stately().useCheckboxGroupState(...args);
export const useColorAreaState: Modules["react-stately"]["useColorAreaState"] = (...args) =>
  stately().useColorAreaState(...args);
export const useColorChannelFieldState: Modules["react-stately"]["useColorChannelFieldState"] = (
  ...args
) => stately().useColorChannelFieldState(...args);
export const useColorFieldState: Modules["react-stately"]["useColorFieldState"] = (...args) =>
  stately().useColorFieldState(...args);
export const useColorPickerState: Modules["react-stately"]["useColorPickerState"] = (...args) =>
  stately().useColorPickerState(...args);
export const useColorSliderState: Modules["react-stately"]["useColorSliderState"] = (...args) =>
  stately().useColorSliderState(...args);
export const useComboBoxState: Modules["react-stately"]["useComboBoxState"] = (...args) =>
  stately().useComboBoxState(...args);
export const useDateFieldState: Modules["react-stately"]["useDateFieldState"] = (...args) =>
  stately().useDateFieldState(...args);
export const useDatePickerState: Modules["react-stately"]["useDatePickerState"] = (...args) =>
  stately().useDatePickerState(...args);
export const useDateRangePickerState: Modules["react-stately"]["useDateRangePickerState"] = (
  ...args
) => stately().useDateRangePickerState(...args);
export const useDisclosureGroupState: Modules["react-stately"]["useDisclosureGroupState"] = (
  ...args
) => stately().useDisclosureGroupState(...args);
export const useDisclosureState: Modules["react-stately"]["useDisclosureState"] = (...args) =>
  stately().useDisclosureState(...args);
export const useListState: Modules["react-stately"]["useListState"] = (...args) =>
  stately().useListState(...args);
export const useMenuTriggerState: Modules["react-stately"]["useMenuTriggerState"] = (...args) =>
  stately().useMenuTriggerState(...args);
export const useNumberFieldState: Modules["react-stately"]["useNumberFieldState"] = (...args) =>
  stately().useNumberFieldState(...args);
export const useOverlayTriggerState: Modules["react-stately"]["useOverlayTriggerState"] = (
  ...args
) => stately().useOverlayTriggerState(...args);
export const useRadioGroupState: Modules["react-stately"]["useRadioGroupState"] = (...args) =>
  stately().useRadioGroupState(...args);
export const useRangeCalendarState: Modules["react-stately"]["useRangeCalendarState"] = (...args) =>
  stately().useRangeCalendarState(...args);
export const useSelectState: Modules["react-stately"]["useSelectState"] = (...args) =>
  stately().useSelectState(...args);
export const useSliderState: Modules["react-stately"]["useSliderState"] = (...args) =>
  stately().useSliderState(...args);
export const useSubmenuTriggerState: Modules["react-stately"]["useSubmenuTriggerState"] = (
  ...args
) => stately().useSubmenuTriggerState(...args);
export const useTabListState: Modules["react-stately"]["useTabListState"] = (...args) =>
  stately().useTabListState(...args);
export const useTableState: Modules["react-stately"]["useTableState"] = (...args) =>
  stately().useTableState(...args);
export const useTimeFieldState: Modules["react-stately"]["useTimeFieldState"] = (...args) =>
  stately().useTimeFieldState(...args);
export const useToggleGroupState: Modules["react-stately"]["useToggleGroupState"] = (...args) =>
  stately().useToggleGroupState(...args);
export const useToggleState: Modules["react-stately"]["useToggleState"] = (...args) =>
  stately().useToggleState(...args);
export const useTooltipTriggerState: Modules["react-stately"]["useTooltipTriggerState"] = (
  ...args
) => stately().useTooltipTriggerState(...args);
export const useTreeState: Modules["react-stately"]["useTreeState"] = (...args) =>
  stately().useTreeState(...args);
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
