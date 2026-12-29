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
import { useMergedRefs } from "./utils.ts";

export type FieldSlot = "label" | "description" | "errorMessage";

export interface FieldContextValue {
  readonly ids: Readonly<Record<FieldSlot, string>>;
  register(slot: FieldSlot): () => void;
  readonly focusControl: () => void;
  /** The element of the control, once it mounted. */
  readonly controlElement: () => DirectHandle | null;
}

export const FieldContext = createContext<FieldContextValue | null>(null);

/** Registers a rendered slot with its field; the id is `undefined` outside a field. */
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

/** `labelProps` go on a rendered label; `aria-labelledby` names the control over `aria-label`. */
export function useLabel(props: UseLabelProps, hasLabel: boolean): LabelResult {
  const labelId = useId();
  return {
    labelProps: { id: labelId },
    fieldProps: namingProps(props, hasLabel ? labelId : undefined),
  };
}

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
  context: FieldContextValue;
}

/** Slot ids join `aria-labelledby`/`aria-describedby` only while the slot is rendered. */
export function useField(props: UseFieldProps = {}): FieldResult {
  const label = useId();
  const description = useId();
  const errorMessage = useId();
  const ids = useMemo(
    () => Object.freeze({ label, description, errorMessage } satisfies Record<FieldSlot, string>),
    [label, description, errorMessage],
  );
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
  const controlElement = useCallback(() => control.current, []);
  const context = useMemo(
    () => ({ ids, register, focusControl, controlElement }),
    [ids, register, focusControl, controlElement],
  );
  const fieldProps = namingProps(props, present.label > 0 ? ids.label : undefined);
  const describedby = [
    props["aria-describedby"],
    present.description > 0 ? ids.description : undefined,
    present.errorMessage > 0 ? ids.errorMessage : undefined,
  ]
    .filter((id) => id !== undefined)
    .join(" ");
  const external = props.ref;
  const ref = useMergedRefs<DirectHandle>(control, external);
  return {
    labelProps: { id: ids.label, onPointerDown: focusControl },
    fieldProps: {
      ref,
      ...fieldProps,
      ...(describedby === "" ? {} : { "aria-describedby": describedby }),
    },
    descriptionProps: { id: ids.description },
    errorMessageProps: { id: ids.errorMessage },
    context,
  };
}
