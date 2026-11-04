/** @jsxImportSource @sytui/react */
import { Panel } from "@sytui/react";

export function OpacityExamples() {
  return (
    <>
      <Panel className="opacity-50" label="PaintIR alpha" />
      <Panel
        className="opacity-50"
        style={{ paint: { opacity: 1 } }}
        label="ANSI-safe typed override"
      />
    </>
  );
}
