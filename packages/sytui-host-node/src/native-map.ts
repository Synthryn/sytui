type CapturedMethod<Receiver, Arguments extends readonly unknown[], Result> = (
  this: Receiver,
  ...arguments_: Arguments
) => Result;

const MAP_CONSTRUCTOR = Map;
const REFLECT_APPLY = Reflect.apply;

function applyCaptured<Receiver, Arguments extends readonly unknown[], Result>(
  method: CapturedMethod<Receiver, Arguments, Result>,
  receiver: Receiver,
  arguments_: Arguments,
): Result {
  return REFLECT_APPLY(method, receiver, arguments_);
}

function captureMapMethod<Receiver, Arguments extends readonly unknown[], Result>(
  key: PropertyKey,
): CapturedMethod<Receiver, Arguments, Result> {
  const descriptor = Object.getOwnPropertyDescriptor(MAP_CONSTRUCTOR.prototype, key);
  const candidate: unknown = descriptor?.value;
  if (!isCapturedMethod<Receiver, Arguments, Result>(candidate)) {
    throw new TypeError(`required Map intrinsic is unavailable: ${String(key)}`);
  }
  return candidate;
}

function isCapturedMethod<Receiver, Arguments extends readonly unknown[], Result>(
  value: unknown,
): value is CapturedMethod<Receiver, Arguments, Result> {
  return typeof value === "function";
}

const MAP_GET = captureMapMethod<ReadonlyMap<unknown, unknown>, [unknown], unknown>("get");
const MAP_SET = captureMapMethod<Map<unknown, unknown>, [unknown, unknown], unknown>("set");
const MAP_DELETE = captureMapMethod<Map<unknown, unknown>, [unknown], boolean>("delete");
const MAP_KEYS = captureMapMethod<ReadonlyMap<unknown, unknown>, [], IterableIterator<unknown>>(
  "keys",
);
const MAP_SIZE = (() => {
  const descriptor = Object.getOwnPropertyDescriptor(MAP_CONSTRUCTOR.prototype, "size");
  const candidate: unknown = descriptor === undefined ? undefined : Reflect.get(descriptor, "get");
  if (!isCapturedMethod<ReadonlyMap<unknown, unknown>, [], number>(candidate)) {
    throw new TypeError("required Map size intrinsic is unavailable");
  }
  return candidate;
})();

export function mapGet<Key, Value>(map: ReadonlyMap<Key, Value>, key: Key): unknown {
  return applyCaptured(MAP_GET, map, [key]);
}

export function mapSet<Key, Value>(map: Map<Key, Value>, key: Key, value: Value): void {
  applyCaptured(MAP_SET, map, [key, value]);
}

export function mapDelete<Key, Value>(map: Map<Key, Value>, key: Key): boolean {
  return applyCaptured(MAP_DELETE, map, [key]);
}

export function mapKeys<Key, Value>(map: ReadonlyMap<Key, Value>): IterableIterator<unknown> {
  return applyCaptured(MAP_KEYS, map, []);
}

export function mapSize<Key, Value>(map: ReadonlyMap<Key, Value>): number {
  return applyCaptured(MAP_SIZE, map, []);
}

export function nativeMap<Key, Value>(): Map<Key, Value> {
  return new MAP_CONSTRUCTOR<Key, Value>();
}
