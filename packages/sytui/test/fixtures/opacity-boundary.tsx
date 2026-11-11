/** @jsxImportSource sytui */

export function OpacityExamples() {
  return (
    <>
      <view className="opacity-50" aria-label="PaintIR alpha" />
      <view
        className="opacity-50"
        style={{ paint: { opacity: 1 } }}
        aria-label="ANSI-safe typed override"
      />
    </>
  );
}
