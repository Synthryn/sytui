import type { ReactElement } from "react";
import { Icon, type IconName } from "@synthryn/sytui";

/** An icon and a label side by side. */
export function IconLabel(props: { icon: IconName; label: string }): ReactElement {
  return (
    <div className="flex flex-row items-center gap-1">
      <Icon name={props.icon} />
      <span>{props.label}</span>
    </div>
  );
}
