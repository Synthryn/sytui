import {
  Box,
  Button,
  Column,
  Focusable,
  Panel,
  Row,
  Sidebar,
  Spacer,
  Stack,
  type UIActionContext,
} from "@sytui/react";

export const catalogueTypes = (
  <Box partStyles={{ root: { className: "fg-muted" } }}>
    <Column key={1n} gap={1}>
      <Row key="row" gap={2}>
        <Button
          label="Save"
          commandId="save"
          onAction={(context: UIActionContext) => {
            void context.commandId;
          }}
        >
          Save
        </Button>
        <Spacer style={{ layout: { width: { kind: "cells", value: 1 } } }} />
      </Row>
      <Stack direction="row">
        <Panel label="Details">
          <text>Details</text>
        </Panel>
      </Stack>
      <Sidebar expanded={false} collapsedWidth={2}>
        <Focusable bindings={[{ commandId: "focus" }]} onAction={() => undefined} />
      </Sidebar>
    </Column>
  </Box>
);

// @ts-expect-error Button exposes semantic actions, not browser events.
export const browserCallback = <Button onClick={() => undefined} />;
// @ts-expect-error A callback receives UIActionContext, not a string.
export const callbackShape = <Button onAction={(_context: string) => undefined} />;
// @ts-expect-error Unknown props are rejected on literals.
export const unknownProp = <Button missing={1} />;
const unknownSpread = { label: "Save", missing: 1 };
// @ts-expect-error Variable spreads cannot smuggle unknown props.
export const unknownVariableSpread = <Button {...unknownSpread} />;
const wrongCallbackSpread = { onAction: (_context: number): void => undefined };
// @ts-expect-error Variable spreads retain the semantic callback contract.
export const wrongCallbackVariable = <Button {...wrongCallbackSpread} />;
// @ts-expect-error Native command IDs remain strings.
export const wrongCommand = <Button commandId={1} />;
// @ts-expect-error Column has a fixed native direction.
export const columnDirection = <Column direction="row" />;
// @ts-expect-error Spacer remains a childless native declaration.
export const spacerChildren = <Spacer>unexpected</Spacer>;
// @ts-expect-error Native part names remain exact.
export const wrongPart = <Box partStyles={{ missing: {} }} />;
// @ts-expect-error Optional styles do not widen nested layout types.
export const wrongStyle = <Stack style={{ layout: { direction: "diagonal" } }} />;
const broadProps: Record<string, unknown> = { label: "Save" };
// @ts-expect-error Direct calls cannot bypass exact props with broad index signatures.
export const broadVariableCall = Button(broadProps);
