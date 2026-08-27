import { isSytuiError, SytuiAppError } from "./errors.ts";
import {
  adapterFailure,
  isBoundedText,
  isRecord,
  isSafeIdentifier,
  MAX_ADAPTER_LABEL_LENGTH,
  malformed,
  readAbortSignalOption,
  readAdapterResult,
  readPublicError,
  raceWithAbort,
  success,
  toPublicError,
} from "./adapters-internals.ts";
import type {
  SytuiAdapterResult,
  SytuiSettingsCodec,
  SytuiSettingsField,
  SytuiSettingsForm,
  SytuiSettingsFormOptions,
  SytuiSettingsFormSnapshot,
  SytuiSettingsSnapshot,
  SytuiSettingsSubmitOptions,
  SytuiSettingsSubmitReceipt,
  SytuiSettingsSource,
} from "./adapters.ts";

const MAX_SETTINGS_DEPTH = 32;
const MAX_SETTINGS_FIELDS = 128;
const MAX_SETTINGS_NODES = 8_192;

export function cloneAndFreezeSettings<Value>(value: Value): SytuiAdapterResult<Value> {
  try {
    const clone = structuredClone(value);
    freezeSettingsValue(clone, { active: new WeakSet<object>(), nodes: 0 }, 0);
    return success(clone);
  } catch (cause: unknown) {
    return adapterFailure(
      "SYTUI_SETTINGS_VALUE_INVALID",
      "sytui settings value cannot be isolated safely",
      "return bounded plain data from the settings codec",
      cause,
    );
  }
}

interface SettingsCloneState {
  readonly active: WeakSet<object>;
  nodes: number;
}

export function freezeSettingsValue(
  value: unknown,
  state: SettingsCloneState,
  depth: number,
): void {
  if (value === null || typeof value !== "object") return;
  if (depth > MAX_SETTINGS_DEPTH)
    throw new Error("settings value exceeds the supported data shape");
  state.nodes += 1;
  if (state.nodes > MAX_SETTINGS_NODES) throw new Error("settings value is too large");
  if (state.active.has(value)) throw new Error("settings value contains a cycle");
  state.active.add(value);
  try {
    if (
      !Array.isArray(value) &&
      Object.getPrototypeOf(value) !== Object.prototype &&
      Object.getPrototypeOf(value) !== null
    ) {
      throw new Error("settings value must use plain data containers");
    }
    for (const key of Reflect.ownKeys(value)) {
      if (Array.isArray(value) && key === "length") continue;
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (descriptor === undefined || !("value" in descriptor)) {
        throw new Error("settings value contains an accessor");
      }
      freezeSettingsValue(descriptor.value, state, depth + 1);
    }
    Object.freeze(value);
  } finally {
    state.active.delete(value);
  }
}

export function sameSettingsValue(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (left === null || right === null || typeof left !== "object" || typeof right !== "object") {
    return false;
  }
  if (Array.isArray(left) || Array.isArray(right)) {
    if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) return false;
  } else if (Object.getPrototypeOf(left) !== Object.getPrototypeOf(right)) {
    return false;
  }
  const leftKeys = Reflect.ownKeys(left);
  const rightKeys = Reflect.ownKeys(right);
  if (leftKeys.length !== rightKeys.length) return false;
  for (const key of leftKeys) {
    if (!rightKeys.includes(key)) return false;
    const leftDescriptor = Object.getOwnPropertyDescriptor(left, key);
    const rightDescriptor = Object.getOwnPropertyDescriptor(right, key);
    if (
      leftDescriptor === undefined ||
      rightDescriptor === undefined ||
      !("value" in leftDescriptor) ||
      !("value" in rightDescriptor) ||
      !sameSettingsValue(leftDescriptor.value, rightDescriptor.value)
    ) {
      return false;
    }
  }
  return true;
}

/** Validate and copy typed settings fields so hostile field objects cannot mutate the form. */
export function readSettingsFields<Value extends object>(
  value: unknown,
  maxFields: number,
): SytuiAdapterResult<readonly SytuiSettingsField<Value>[]> {
  try {
    if (!Array.isArray(value) || value.length === 0 || value.length > maxFields) {
      return adapterFailure(
        "SYTUI_SETTINGS_FIELDS_INVALID",
        "sytui settings form has an invalid field count",
        `provide between 1 and ${maxFields} bounded fields`,
      );
    }
    const keys = new Set<string>();
    const fields: SytuiSettingsField<Value>[] = [];
    for (const candidate of value) {
      if (!isSettingsField<Value>(candidate, keys)) return malformed("settings field");
      keys.add(candidate.key);
      fields.push(Object.freeze({ ...candidate }));
    }
    return success(Object.freeze(fields));
  } catch {
    return malformed("settings field");
  }
}

function isSettingsField<Value extends object>(
  value: unknown,
  keys: ReadonlySet<string>,
): value is SytuiSettingsField<Value> {
  try {
    if (!isRecord(value)) return false;
    const key = value.key;
    const kind = value.kind;
    const label = value.label;
    const parse = value.parse;
    const disabled = value.disabled;
    return (
      isSafeIdentifier(key) &&
      !keys.has(key) &&
      (kind === "boolean" || kind === "number" || kind === "select" || kind === "text") &&
      isBoundedText(label, MAX_ADAPTER_LABEL_LENGTH, true) &&
      typeof parse === "function" &&
      (disabled === undefined || typeof disabled === "boolean")
    );
  } catch {
    return false;
  }
}

export function parseSettings<Value>(
  codec: SytuiSettingsCodec<Value>,
  value: unknown,
): SytuiAdapterResult<Value> {
  try {
    const parsed = codec.parse(value);
    if (
      !isRecord(parsed) ||
      typeof parsed.ok !== "boolean" ||
      (!parsed.ok && !isSytuiError(parsed.error))
    ) {
      return adapterFailure(
        "SYTUI_SETTINGS_CODEC_INVALID",
        "sytui settings codec returned an invalid result",
        "return a discriminated adapter result from the settings codec",
      );
    }
    if (!parsed.ok) {
      const error = readPublicError(parsed.error);
      return error.ok
        ? Object.freeze({ ok: false as const, error: error.value })
        : adapterFailure(
            "SYTUI_SETTINGS_CODEC_INVALID",
            "sytui settings codec returned an invalid error",
            "return a complete redacted error from the settings codec",
          );
    }
    const isolated = cloneAndFreezeSettings(parsed.value);
    if (!isolated.ok) return isolated;
    return success(isolated.value);
  } catch (cause: unknown) {
    return adapterFailure(
      "SYTUI_SETTINGS_CODEC_FAILED",
      "sytui settings codec failed",
      "repair the settings codec and retry",
      cause,
    );
  }
}

interface SettingsFormState<Value> {
  baseline: Value;
}

function readSettingsFormSnapshot<Value extends object>(
  source: SytuiSettingsSource<Value>,
  baseline: Value,
): SytuiSettingsFormSnapshot<Value> {
  const current = source.snapshot;
  return Object.freeze({
    dirty: !sameSettingsValue(current.values, baseline),
    revision: current.revision,
    values: current.values,
  });
}

function resetSettingsForm<Value extends object>(
  source: SytuiSettingsSource<Value>,
  state: SettingsFormState<Value>,
): SytuiAdapterResult<SytuiSettingsSnapshot<Value>> {
  const reset = source.setValues(state.baseline);
  if (reset.ok) state.baseline = reset.value.values;
  return reset;
}

function setSettingsFormField<Value extends object>(
  fields: readonly SytuiSettingsField<Value>[],
  source: SytuiSettingsSource<Value>,
  key: keyof Value & string,
  input: string,
): SytuiAdapterResult<SytuiSettingsSnapshot<Value>> {
  const field = fields.find((candidate) => candidate.key === key);
  if (field === undefined) {
    return adapterFailure(
      "SYTUI_SETTINGS_FIELD_UNKNOWN",
      "sytui settings field is unknown",
      "choose a field declared by the settings form",
    );
  }
  if (field.disabled === true) {
    return adapterFailure(
      "SYTUI_SETTINGS_FIELD_DISABLED",
      "sytui settings field is disabled",
      "enable the field before editing its value",
    );
  }
  let parsed: SytuiAdapterResult<Value[keyof Value & string]>;
  try {
    parsed = readAdapterResult<Value[keyof Value & string]>(
      field.parse(input),
      "settings field parser",
    );
  } catch (cause: unknown) {
    return adapterFailure(
      "SYTUI_SETTINGS_FIELD_INVALID",
      "sytui settings field rejected input",
      "provide a value accepted by the field parser",
      cause,
    );
  }
  if (!parsed.ok) return parsed;
  return source.update((current) => {
    const next = { ...current };
    Object.defineProperty(next, key, {
      configurable: true,
      enumerable: true,
      value: parsed.value,
      writable: true,
    });
    return next;
  });
}

async function submitSettingsForm<Value extends object>(
  options: SytuiSettingsFormOptions<Value>,
  state: SettingsFormState<Value>,
  submitOptions: SytuiSettingsSubmitOptions,
): Promise<SytuiAdapterResult<SytuiSettingsSubmitReceipt>> {
  if (options.onSubmit === undefined) {
    return adapterFailure(
      "SYTUI_SETTINGS_SUBMIT_UNAVAILABLE",
      "sytui settings form has no submit handler",
      "provide onSubmit or persist the source from application code",
    );
  }
  const checkedSignal = readAbortSignalOption(submitOptions, "settings submit options");
  if (!checkedSignal.ok) return checkedSignal;
  const submitted = options.source.snapshot;
  const revision = submitted.revision;
  const signal = checkedSignal.value;
  if (signal?.aborted) {
    return success(Object.freeze({ error: null, outcome: "cancelled" as const, revision }));
  }
  const submitPromise = Promise.resolve()
    .then(() => options.onSubmit?.(submitted.values))
    .then(
      () => ({ ok: true as const }),
      (cause: unknown) => ({ ok: false as const, cause }),
    );
  try {
    const result = await raceWithAbort(submitPromise, signal);
    if (result === "aborted") {
      return success(Object.freeze({ error: null, outcome: "cancelled" as const, revision }));
    }
    if (!result.ok) {
      return success(
        Object.freeze({
          error: toPublicError(
            "SYTUI_SETTINGS_SUBMIT_FAILED",
            "sytui settings submit failed",
            "repair the application settings handler and retry",
            result.cause,
          ),
          outcome: "failed" as const,
          revision,
        }),
      );
    }
  } catch (cause: unknown) {
    return success(
      Object.freeze({
        error: toPublicError(
          "SYTUI_SETTINGS_SUBMIT_FAILED",
          "sytui settings submit failed",
          "repair the application settings handler and retry",
          cause,
        ),
        outcome: "failed" as const,
        revision,
      }),
    );
  }
  const current = options.source.snapshot;
  if (current.revision !== revision || !sameSettingsValue(current.values, submitted.values)) {
    return success(
      Object.freeze({
        error: toPublicError(
          "SYTUI_SETTINGS_SUBMIT_CONFLICT",
          "sytui settings changed during submit",
          "review the latest settings and submit again",
        ),
        outcome: "failed" as const,
        revision: current.revision,
      }),
    );
  }
  state.baseline = current.values;
  return success(Object.freeze({ error: null, outcome: "completed" as const, revision }));
}

/** Compose typed fields over a validated settings source without owning storage. */
export function createSytuiSettingsForm<Value extends object>(
  options: SytuiSettingsFormOptions<Value>,
): SytuiSettingsForm<Value> {
  const checkedFields = readSettingsFields<Value>(options.fields, MAX_SETTINGS_FIELDS);
  if (!checkedFields.ok) throw new SytuiAppError(checkedFields.error);
  const fields = checkedFields.value;
  const state: SettingsFormState<Value> = { baseline: options.source.snapshot.values };
  return Object.freeze({
    fields,
    get snapshot(): SytuiSettingsFormSnapshot<Value> {
      return readSettingsFormSnapshot(options.source, state.baseline);
    },
    reset: (): SytuiAdapterResult<SytuiSettingsSnapshot<Value>> =>
      resetSettingsForm(options.source, state),
    setField: (key: keyof Value & string, input: string) =>
      setSettingsFormField(fields, options.source, key, input),
    submit: (submitOptions: SytuiSettingsSubmitOptions = {}) =>
      submitSettingsForm(options, state, submitOptions),
  });
}
