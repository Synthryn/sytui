/** @jsxImportSource @synthryn/sytui */

export function OpacityExamples() {
  return (
    <>
      <div className="opacity-50" aria-label="PaintIR alpha" />
      <div
        className="opacity-50"
        style={{ paint: { opacity: 1 } }}
        aria-label="ANSI-safe typed override"
      />
    </>
  );
}
