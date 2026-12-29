import { createContext, createElement, useContext, type ReactElement, type Ref } from "react";
import type { DirectHandle } from "../../react/index.ts";
import { useFieldSlot } from "../shared/field.ts";
import { usePixelRoute } from "../shared/route.ts";
import { FIELD_HELP_DROP_CLASS_NAME } from "../shared/spacing.ts";
import {
  useRenderProps,
  toIntrinsicProps,
  type RenderProps,
  type RenderValues,
} from "../shared/props-render.ts";

export interface FieldErrorRenderProps extends RenderValues {
  isInvalid: boolean;
  validationErrors: readonly string[];
}

export interface FieldErrorProps extends RenderProps<FieldErrorRenderProps> {
  id?: string;
  ref?: Ref<DirectHandle>;
}

/** What a field publishes about its validation; `FieldError` renders while `isInvalid`. */
export interface FieldErrorContextValue {
  isInvalid: boolean;
  validationErrors: readonly string[];
}

export const FieldErrorContext = createContext<FieldErrorContextValue | null>(null);

export const FIELD_ERROR_CLASS_NAME = "text-destructive";

/** The error of an invalid field: a polite live `status` that describes the control. Renders nothing while valid. */
export function FieldError(props: FieldErrorProps): ReactElement | null {
  const validation = useContext(FieldErrorContext);
  const pixel = usePixelRoute();
  const { id, field } = useFieldSlot(validation?.isInvalid === true ? "errorMessage" : null);
  const values: FieldErrorRenderProps = {
    isInvalid: validation?.isInvalid === true,
    validationErrors: validation?.validationErrors ?? [],
  };
  const resolved = useRenderProps({
    ...props,
    values,
    defaultClassName:
      field !== null && pixel
        ? `${FIELD_ERROR_CLASS_NAME} ${FIELD_HELP_DROP_CLASS_NAME}`
        : FIELD_ERROR_CLASS_NAME,
    defaultChildren: values.validationErrors.join(" "),
  });
  if (!values.isInvalid) return null;
  return createElement(
    "span",
    toIntrinsicProps({
      ...props,
      ...resolved,
      ...(props.id === undefined && id !== undefined ? { id } : {}),
      role: "status",
      "aria-live": "polite",
    }),
  );
}
