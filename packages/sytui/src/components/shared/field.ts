import {
  createContext,
  useCallback,
  useContext,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type Ref,
} from "react";
import type { DirectHandle } from "../../react/index.ts";
import { mergeRefs } from "./utils.ts";

/** The parts of a field that are optional and register themselves when rendered. */
export type FieldSlot = "label" | "description" | "errorMessage";

/** What `Label`, `Text slot="description"` and `FieldError` read from their field. */
export interface FieldContextValue {
  /** The id each slot publishes while it is rendered. */
  readonly ids: Readonly<Record<FieldSlot, string>>;
  /** A slot calls this in a layout effect; the returned function unregisters it. */
  register(slot: FieldSlot): () => void;
  /** Moves focus to the field's control (what pressing the label does). */
  readonly focusControl: () => void;
}

export const FieldContext = createContext<FieldContextValue | null>(null);

/** Registers a rendered slot with its field and returns the id it must carry, or `undefined` outside a field (or for `null`). */
export function useFieldSlot(slot: FieldSlot | null): {
  id: string | undefined;
  field: FieldContextValue | null;
} {
  const field = useContext(FieldContext);
  useLayoutEffect(() => (slot === null ? undefined : field?.register(slot)), [field, slot]);
  return { id: slot === null ? undefined : field?.ids[slot], field };
}

export interface UseLabelProps {
  /** A label that is not rendered as a `Label`: becomes `aria-label`. */
  label?: string | undefined;
  "aria-label"?: string | undefined;
  "aria-labelledby"?: string | undefined;
}

export interface LabelResult {
  labelProps: { id: string };
  fieldProps: { "aria-label"?: string; "aria-labelledby"?: string };
}

/**
 * The naming half of a field: `labelProps.id` goes on a rendered label, `fieldProps` on the
 * control. A control is named by its `aria-labelledby` when that resolves, else `aria-label`.
 */
export function useLabel(props: UseLabelProps, hasLabel: boolean): LabelResult {
  const labelId = useId();
  return {
    labelProps: { id: labelId },
    fieldProps: namingProps(props, hasLabel ? labelId : undefined),
  };
}

/** `aria-label` plus `aria-labelledby` (the rendered label's id first); shared by `useLabel` and `useField` so both reference the id the label actually carries. */
function namingProps(props: UseLabelProps, labelId: string | undefined): LabelResult["fieldProps"] {
  const ariaLabel = props["aria-label"] ?? props.label;
  const labelledby = [labelId, props["aria-labelledby"]].filter((id) => id !== undefined).join(" ");
  return {
    ...(ariaLabel === undefined ? {} : { "aria-label": ariaLabel }),
    ...(labelledby === "" ? {} : { "aria-labelledby": labelledby }),
  };
}

export interface UseFieldProps extends UseLabelProps {
  "aria-describedby"?: string | undefined;
  /** The caller's ref to the control, merged with the one returned in `fieldProps`. */
  ref?: Ref<DirectHandle> | undefined;
}

export interface FieldResult {
  /** `onPointerDown` focuses the control; a press handler would make the label a button. */
  labelProps: { id: string; onPointerDown: () => void };
  fieldProps: {
    ref: Ref<DirectHandle> | undefined;
    "aria-label"?: string;
    "aria-labelledby"?: string;
    "aria-describedby"?: string;
  };
  descriptionProps: { id: string };
  errorMessageProps: { id: string };
  /** Provide this as `FieldContext` so the slots can find the field. */
  context: FieldContextValue;
}

/**
 * The state of one labelled field. Slot ids join `aria-labelledby`/`aria-describedby` only while
 * the slot is rendered, so a field without a description never references a missing node.
 */
export function useField(props: UseFieldProps = {}): FieldResult {
  const ids = {
    label: useId(),
    description: useId(),
    errorMessage: useId(),
  } satisfies Record<FieldSlot, string>;
  const control = useRef<DirectHandle | null>(null);
  const [present, setPresent] = useState<Readonly<Record<FieldSlot, number>>>({
    label: 0,
    description: 0,
    errorMessage: 0,
  });
  const register = useCallback((slot: FieldSlot): (() => void) => {
    setPresent((before) => ({ ...before, [slot]: before[slot] + 1 }));
    return () => setPresent((before) => ({ ...before, [slot]: before[slot] - 1 }));
  }, []);
  const focusControl = useCallback(() => control.current?.focus(), []);
  const context = useMemo(
    () => ({ ids: Object.freeze(ids), register, focusControl }),
    // `useId` values are stable for the component's life.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [ids.label, ids.description, ids.errorMessage, register, focusControl],
  );
  const fieldProps = namingProps(props, present.label > 0 ? ids.label : undefined);
  const labelledby = fieldProps["aria-labelledby"];
  const describedby = [
    props["aria-describedby"],
    present.description > 0 ? ids.description : undefined,
    present.errorMessage > 0 ? ids.errorMessage : undefined,
  ]
    .filter((id) => id !== undefined)
    .join(" ");
  const external = props.ref;
  const ref = useMemo(() => mergeRefs<DirectHandle>(control, external), [external]);
  return {
    labelProps: { id: ids.label, onPointerDown: focusControl },
    fieldProps: {
      ref,
      ...(fieldProps["aria-label"] === undefined ? {} : { "aria-label": fieldProps["aria-label"] }),
      ...(labelledby === undefined ? {} : { "aria-labelledby": labelledby }),
      ...(describedby === "" ? {} : { "aria-describedby": describedby }),
    },
    descriptionProps: { id: ids.description },
    errorMessageProps: { id: ids.errorMessage },
    context,
  };
}
