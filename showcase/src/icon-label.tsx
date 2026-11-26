import type { ReactElement } from "react";

/** An icon glyph and a label side by side; the glyph is its own run so the label keeps the interface face. */
export function IconLabel(props: { icon: string; label: string }): ReactElement {
  return (
    <div className="flex flex-row items-center gap-1">
      <span>{props.icon}</span>
      <span>{props.label}</span>
    </div>
  );
}
