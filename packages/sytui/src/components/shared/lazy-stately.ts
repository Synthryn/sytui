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
  load("react-stately").useCalendarState(...args);
export const useCheckboxGroupState: Modules["react-stately"]["useCheckboxGroupState"] = (...args) =>
  load("react-stately").useCheckboxGroupState(...args);
export const useColorAreaState: Modules["react-stately"]["useColorAreaState"] = (...args) =>
  load("react-stately").useColorAreaState(...args);
export const useColorChannelFieldState: Modules["react-stately"]["useColorChannelFieldState"] = (
  ...args
) => load("react-stately").useColorChannelFieldState(...args);
export const useColorFieldState: Modules["react-stately"]["useColorFieldState"] = (...args) =>
  load("react-stately").useColorFieldState(...args);
export const useColorPickerState: Modules["react-stately"]["useColorPickerState"] = (...args) =>
  load("react-stately").useColorPickerState(...args);
export const useColorSliderState: Modules["react-stately"]["useColorSliderState"] = (...args) =>
  load("react-stately").useColorSliderState(...args);
export const useComboBoxState: Modules["react-stately"]["useComboBoxState"] = (...args) =>
  load("react-stately").useComboBoxState(...args);
export const useDateFieldState: Modules["react-stately"]["useDateFieldState"] = (...args) =>
  load("react-stately").useDateFieldState(...args);
export const useDatePickerState: Modules["react-stately"]["useDatePickerState"] = (...args) =>
  load("react-stately").useDatePickerState(...args);
export const useDateRangePickerState: Modules["react-stately"]["useDateRangePickerState"] = (
  ...args
) => load("react-stately").useDateRangePickerState(...args);
export const useDisclosureGroupState: Modules["react-stately"]["useDisclosureGroupState"] = (
  ...args
) => load("react-stately").useDisclosureGroupState(...args);
export const useDisclosureState: Modules["react-stately"]["useDisclosureState"] = (...args) =>
  load("react-stately").useDisclosureState(...args);
export const useListState: Modules["react-stately"]["useListState"] = (...args) =>
  load("react-stately").useListState(...args);
export const useMenuTriggerState: Modules["react-stately"]["useMenuTriggerState"] = (...args) =>
  load("react-stately").useMenuTriggerState(...args);
export const useNumberFieldState: Modules["react-stately"]["useNumberFieldState"] = (...args) =>
  load("react-stately").useNumberFieldState(...args);
export const useOverlayTriggerState: Modules["react-stately"]["useOverlayTriggerState"] = (
  ...args
) => load("react-stately").useOverlayTriggerState(...args);
export const useRadioGroupState: Modules["react-stately"]["useRadioGroupState"] = (...args) =>
  load("react-stately").useRadioGroupState(...args);
export const useRangeCalendarState: Modules["react-stately"]["useRangeCalendarState"] = (...args) =>
  load("react-stately").useRangeCalendarState(...args);
export const useSelectState: Modules["react-stately"]["useSelectState"] = (...args) =>
  load("react-stately").useSelectState(...args);
export const useSliderState: Modules["react-stately"]["useSliderState"] = (...args) =>
  load("react-stately").useSliderState(...args);
export const useSubmenuTriggerState: Modules["react-stately"]["useSubmenuTriggerState"] = (
  ...args
) => load("react-stately").useSubmenuTriggerState(...args);
export const useTabListState: Modules["react-stately"]["useTabListState"] = (...args) =>
  load("react-stately").useTabListState(...args);
export const useTableState: Modules["react-stately"]["useTableState"] = (...args) =>
  load("react-stately").useTableState(...args);
export const useTimeFieldState: Modules["react-stately"]["useTimeFieldState"] = (...args) =>
  load("react-stately").useTimeFieldState(...args);
export const useToggleGroupState: Modules["react-stately"]["useToggleGroupState"] = (...args) =>
  load("react-stately").useToggleGroupState(...args);
export const useToggleState: Modules["react-stately"]["useToggleState"] = (...args) =>
  load("react-stately").useToggleState(...args);
export const useTooltipTriggerState: Modules["react-stately"]["useTooltipTriggerState"] = (
  ...args
) => load("react-stately").useTooltipTriggerState(...args);
export const useTreeState: Modules["react-stately"]["useTreeState"] = (...args) =>
  load("react-stately").useTreeState(...args);
export const parseColor: Modules["react-stately/Color"]["parseColor"] = (...args) =>
  load("react-stately/Color").parseColor(...args);

/** The React context carrying a `Form`'s server errors to its fields. */
export function formValidationContext(): Modules["react-stately/private/form/useFormValidationState"]["FormValidationContext"] {
  return load("react-stately/private/form/useFormValidationState").FormValidationContext;
}

/** `@internationalized/date`, loaded on first use. */
export function endOfMonth(date: CalendarDate): CalendarDate {
  return load("@internationalized/date").endOfMonth(date);
}
export function endOfWeek(
  date: CalendarDate,
  locale: string,
  firstDayOfWeek?: DayOfWeek,
): CalendarDate {
  return load("@internationalized/date").endOfWeek(date, locale, firstDayOfWeek);
}
export function startOfWeek(
  date: CalendarDate,
  locale: string,
  firstDayOfWeek?: DayOfWeek,
): CalendarDate {
  return load("@internationalized/date").startOfWeek(date, locale, firstDayOfWeek);
}
export const createCalendar: Modules["@internationalized/date"]["createCalendar"] = (...args) =>
  load("@internationalized/date").createCalendar(...args);
export const isSameDay: Modules["@internationalized/date"]["isSameDay"] = (...args) =>
  load("@internationalized/date").isSameDay(...args);
export const isSameMonth: Modules["@internationalized/date"]["isSameMonth"] = (...args) =>
  load("@internationalized/date").isSameMonth(...args);
export const today: Modules["@internationalized/date"]["today"] = (...args) =>
  load("@internationalized/date").today(...args);

/** A `DateFormatter` (the class is not importable ahead of its first use). */
export function newDateFormatter(
  ...args: ConstructorParameters<Modules["@internationalized/date"]["DateFormatter"]>
): InstanceType<Modules["@internationalized/date"]["DateFormatter"]> {
  return new (load("@internationalized/date").DateFormatter)(...args);
}

/** A `CalendarDate` (the class is not importable ahead of its first use). */
export function newCalendarDate(
  ...args: ConstructorParameters<Modules["@internationalized/date"]["CalendarDate"]>
): InstanceType<Modules["@internationalized/date"]["CalendarDate"]> {
  return new (load("@internationalized/date").CalendarDate)(...args);
}
