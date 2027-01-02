import type { Amounts } from "./load.ts";

export const NONE: Amounts = Object.freeze({
  elements: 0,
  text: 0,
  context: 0,
  records: 0,
  sent: 0,
});

/** Each amount made of the two in `a` and `b`. */
export const each = (a: Amounts, b: Amounts, make: (a: number, b: number) => number): Amounts => ({
  elements: make(a.elements, b.elements),
  text: make(a.text, b.text),
  context: make(a.context, b.context),
  records: make(a.records, b.records),
  sent: make(a.sent, b.sent),
});

export const sum = (a: Amounts, b: Amounts): Amounts => each(a, b, (x, y) => x + y);
/** `a` without `b`, and never less than nothing. */
export const rest = (a: Amounts, b: Amounts): Amounts => each(a, b, (x, y) => Math.max(0, x - y));
export const least = (a: Amounts, b: Amounts): Amounts => each(a, b, Math.min);
export const times = (a: Amounts, factor: number): Amounts =>
  factor === 1 ? a : each(a, a, (x) => x * factor);

/** Whether `a` takes no more than `most` of anything. */
export const isWithin = (a: Amounts, most: Amounts): boolean =>
  a.elements <= most.elements &&
  a.text <= most.text &&
  a.context <= most.context &&
  a.records <= most.records &&
  a.sent <= most.sent;

export const isSameAmount = (a: Amounts, b: Amounts): boolean => isWithin(a, b) && isWithin(b, a);
