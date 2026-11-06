/** @jsxRuntime classic */
/** @jsx React.createElement */
// Classic runtime: the module graph must not link react/jsx-runtime before the
// public entrypoint has checked the installed React version.
import * as React from "react";
import type { ReactElement } from "react";
import { cx } from "@sytui/ui";
import { Row, Text } from "../catalogue.ts";
import { partProps, type KitPartStyles, type KitSurfaceProps } from "./shared.ts";

export type StepState = "done" | "current" | "upcoming";
export type StepsPart = "root" | "done" | "current" | "upcoming";

/** Default utilities of a step pill's parts; build a progress rail from your own primitives with them. */
export function stepsVariants(): Readonly<Record<StepsPart, string>> {
  return {
    root: "row items-center gap-1",
    done: "px-1 rounded-md fg-text",
    current: "px-1 rounded-md bg-raised fg-focus bold",
    upcoming: "px-1 rounded-md fg-muted",
  };
}

export interface StepItem {
  readonly id: string;
  readonly label: string;
}

export interface StepsProps extends KitSurfaceProps {
  readonly steps: readonly StepItem[];
  /** Zero-based index of the current step; earlier steps are done, later ones upcoming. */
  readonly current: number;
  /** Draw `x` for done steps instead of `✓`. */
  readonly ascii?: boolean;
  readonly partStyles?: KitPartStyles<StepsPart>;
}

/** Numbered progress pills for a multi-step flow: `✓ Profile  02 Model  03 Review`. */
export function Steps({
  steps,
  current,
  ascii = false,
  partStyles,
  id,
  className,
  style,
}: StepsProps): ReactElement {
  const variants = stepsVariants();
  const root = partProps(partStyles, "root", cx(variants.root, className), style);
  return (
    <Row id={id} label="steps" className={root.className} style={root.style}>
      {steps.map((step, index) => {
        const state: StepState =
          index < current ? "done" : index === current ? "current" : "upcoming";
        const mark = state === "done" ? (ascii ? "x" : "✓") : String(index + 1).padStart(2, "0");
        return (
          <Text
            key={step.id}
            text={`${mark} ${step.label}`}
            label={`Step ${String(index + 1)} of ${String(steps.length)}: ${step.label} (${state})`}
            {...partProps(partStyles, state, variants[state])}
          />
        );
      })}
    </Row>
  );
}
