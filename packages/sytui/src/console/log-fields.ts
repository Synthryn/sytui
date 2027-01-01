import { isRecord, isSafeCount } from "../runtime/guards.ts";
import { plainText } from "./log-text.ts";

/** Reads one field of a line that somebody else sent; throws where it is not what it must be. */
export type Read<Value> = (value: unknown) => Value;

export type Fields = Readonly<Record<string, unknown>>;

export function wrong(what: string): TypeError {
  return new TypeError(what);
}

export const fields: Read<Fields> = (value) => {
  if (!isRecord(value)) throw wrong("not an object");
  return value;
};

/** Without control codes, whoever sent it. */
export const text: Read<string> = (value) => {
  if (typeof value !== "string") throw wrong("not a text");
  return plainText(value);
};

export const flag: Read<boolean> = (value) => {
  if (typeof value !== "boolean") throw wrong("not true or false");
  return value;
};

export const count: Read<number> = (value) => {
  if (!isSafeCount(value)) throw wrong("not a whole number from 0");
  return value;
};

export const number: Read<number> = (value) => {
  if (typeof value !== "number" || !Number.isFinite(value)) throw wrong("not a number");
  return value;
};

/** An ISO time in UTC, as `toISOString` writes it. */
export const time: Read<string> = (value) => {
  if (typeof value !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/u.test(value)) {
    throw wrong("not a time");
  }
  if (Number.isNaN(Date.parse(value))) throw wrong("not a time");
  return value;
};

export function oneOf<const Value>(...allowed: readonly Value[]): Read<Value> {
  return (value) => {
    const found = allowed.find((one) => one === value);
    if (found === undefined) throw wrong(`not one of ${allowed.join(", ")}`);
    return found;
  };
}

export function nullable<Value>(read: Read<Value>): Read<Value | null> {
  return (value) => (value === null ? null : read(value));
}

export function list<Value>(read: Read<Value>): Read<Value[]> {
  return (value) => {
    if (!Array.isArray(value)) throw wrong("not a list");
    return value.map((one: unknown) => read(one));
  };
}
