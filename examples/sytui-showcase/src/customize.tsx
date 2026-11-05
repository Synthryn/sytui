import type { ReactElement } from "react";
import {
  Box,
  Button,
  CodeBlock,
  Column,
  RadioCard,
  Row,
  SegmentedControl,
  Stepper,
  Text,
  Toggle,
} from "@sytui/react";
import { cx, type UIPartStyle } from "sytui/ui";
import type { ShowcaseState } from "./index.tsx";
import { FONT_SIZE_RANGE, TONES } from "./data.ts";
import { Demo, Line, Page, Split } from "./ui.tsx";

interface CustomizeProps {
  readonly state: ShowcaseState;
  readonly columns: number;
}

/** `className` utilities per tone: the whole restyle is these strings. */
const TONE_CLASSES = {
  primary: "bg-brand fg-heading rounded-lg",
  success: "bg-success fg-canvas rounded-full px-2",
  danger: "bg-transparent border-danger fg-danger rounded-none",
} as const;

const CLASS_NAME_SOURCE = [
  '<Button className="bg-brand rounded-lg" />',
  '<Button className="bg-success rounded-full" />',
  '<Button className="border-danger fg-danger" />',
].join("\n");

const PARTS_SOURCE = [
  "<Stepper partStyles={{",
  '  root: { className: "border-focus" },',
  '  value: { className: "fg-accent" },',
  "}} />",
  '<Box style={{ recipe: "callout" }} />',
].join("\n");

const PRIMITIVES_SOURCE = [
  '<Row className="row gap-0">',
  "  {[1, 2, 3, 4, 5].map((n) => (",
  '    <Button key={n} variant="ghost"',
  "      commandId={`rating.${n}`}>",
  '      <Text text={n <= value ? "★" : "☆"} />',
  "    </Button>))}",
  "</Row>",
].join("\n");

const STEPPER_PARTS: Readonly<Record<"root" | "value", UIPartStyle>> = {
  root: { className: "border-focus" },
  value: { className: "fg-accent bold" },
};

export function CustomizePage({ state, columns }: CustomizeProps): ReactElement {
  const codeColumns = Math.max(24, Math.floor((columns - 27) / (columns >= 96 ? 2 : 1)) - 6);
  return (
    <Page
      title="Customization"
      description="Restyle with className, override parts and recipes, or build from primitives."
    >
      <Split columns={columns}>
        <Demo title="className" description="One component, restyled with utilities.">
          <SegmentedControl
            label="tone"
            activeId={state.tone}
            items={TONES.map((id) => ({ id, label: ` ${id} `, commandId: `showcase.tone.${id}` }))}
          />
          <Line>
            <Button
              label="Restyled button"
              variant="secondary"
              commandId="showcase.progress"
              className={TONE_CLASSES[state.tone]}
            >
              <Text text="Restyled button" />
            </Button>
            <Toggle
              label="Restyled toggle"
              pressed
              className={cx("rounded-full", state.tone === "danger" && "border-danger")}
            />
          </Line>
          <CodeBlock
            label="className source"
            language="tsx"
            code={CLASS_NAME_SOURCE}
            columns={codeColumns}
          />
        </Demo>
        <Demo title="Recipes and parts" description="Name a part, or reuse a theme recipe.">
          <Line>
            <Stepper
              label="font size"
              className="items-center"
              value={state.fontSize}
              min={FONT_SIZE_RANGE.min}
              max={FONT_SIZE_RANGE.max}
              decrementCommandId="showcase.font-size.decrement"
              incrementCommandId="showcase.font-size.increment"
              partStyles={STEPPER_PARTS}
            />
            <Box className="row px-1" style={{ recipe: "callout" }}>
              <Text text="callout recipe" className="fg-heading" />
            </Box>
          </Line>
          <RadioCard
            label="Midnight"
            description="partStyles.title recolors only the heading"
            selected
            partStyles={{ title: { className: "fg-accent bold" } }}
          />
          <CodeBlock
            label="parts source"
            language="tsx"
            code={PARTS_SOURCE}
            columns={codeColumns}
          />
        </Demo>
      </Split>
      <Demo title="From primitives" description="A rating built from Row, Button and Text only.">
        <Row className="row gap-4 items-center">
          <Column className="col gap-1">
            <Rating value={state.rating} />
            <Text text={`${String(state.rating)} of 5`} className="fg-muted" />
          </Column>
          <CodeBlock
            label="primitives source"
            language="tsx"
            code={PRIMITIVES_SOURCE}
            columns={Math.max(24, Math.min(codeColumns, columns - 50))}
          />
        </Row>
      </Demo>
    </Page>
  );
}

const STARS = [1, 2, 3, 4, 5] as const;

/** A custom control: no kit component, only primitives and the recipe-free utilities. */
function Rating({ value }: { readonly value: number }): ReactElement {
  return (
    <Row label="rating" className="row gap-0">
      {STARS.map((star) => (
        <Button
          key={star}
          label={`${String(star)} stars`}
          variant="ghost"
          commandId={`showcase.rating.${String(star)}`}
          className="px-0 fg-warning"
        >
          <Text text={star <= value ? "★" : "☆"} />
        </Button>
      ))}
    </Row>
  );
}
