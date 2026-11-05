/** @jsxRuntime classic */
/** @jsx React.createElement */
// Classic runtime: the module graph must not link react/jsx-runtime before the
// public entrypoint has checked the installed React version.
import * as React from "react";
import type { ReactElement } from "react";
import { cx } from "@sytui/ui";
import { Button, Row, Text } from "../catalogue.ts";
import { partProps, type KitPartStyles, type KitSurfaceProps } from "./shared.ts";

export type StepperPart = "root" | "decrement" | "value" | "increment";

const STEP_BUTTON = "px-1 border-surface bg-transparent rounded-md fg-muted hover:fg-text";

/** Default utilities of a stepper's parts; build a stepper from your own primitives with them. */
export function stepperVariants(): Readonly<Record<StepperPart, string>> {
  return {
    root: "row rounded-md border-border bg-surface",
    decrement: STEP_BUTTON,
    value: "w-6 text-center fg-text",
    increment: STEP_BUTTON,
  };
}

export interface StepperProps extends KitSurfaceProps {
  readonly value: number;
  readonly min?: number;
  readonly max?: number;
  /** Accessible name, extended to "decrease <label>" and "increase <label>". */
  readonly label?: string;
  readonly disabled?: boolean;
  readonly decrementCommandId?: string;
  readonly incrementCommandId?: string;
  readonly partStyles?: KitPartStyles<StepperPart>;
}

/** A bordered `[−] 28 [+]` number stepper; the caller owns the value and the commands. */
export function Stepper({
  value,
  min = Number.NEGATIVE_INFINITY,
  max = Number.POSITIVE_INFINITY,
  label = "value",
  disabled = false,
  decrementCommandId = "stepper.decrement",
  incrementCommandId = "stepper.increment",
  partStyles,
  id,
  className,
  style,
}: StepperProps): ReactElement {
  const variants = stepperVariants();
  const root = partProps(partStyles, "root", cx(variants.root, className), style);
  return (
    <Row
      id={id}
      label={label}
      semantics={{ role: "region", value: String(value) }}
      className={root.className}
      style={root.style}
    >
      <Button
        {...partProps(partStyles, "decrement", variants.decrement)}
        label={`decrease ${label}`}
        variant="ghost"
        commandId={decrementCommandId}
        disabled={disabled || value <= min}
      >
        <Text text="−" />
      </Button>
      <Text text={String(value)} {...partProps(partStyles, "value", variants.value)} />
      <Button
        {...partProps(partStyles, "increment", variants.increment)}
        label={`increase ${label}`}
        variant="ghost"
        commandId={incrementCommandId}
        disabled={disabled || value >= max}
      >
        <Text text="+" />
      </Button>
    </Row>
  );
}
