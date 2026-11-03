// Page 1: Button variants, Card, Badge, Avatar, Breadcrumb.
import { Avatar, Badge, Breadcrumb, Button, Card, Stack, Text } from "sytui/ui";

const row = (children, gap = 2) =>
  Stack({ direction: "row", gap, className: `row gap-${String(gap)}`, children });

function buttons(disabled) {
  return row(
    ["primary", "secondary", "ghost", "danger"].map((variant) =>
      Button({
        label: variant,
        variant,
        disabled,
        commandId: "noop",
        children: Text({ text: variant[0].toUpperCase() + variant.slice(1) }),
      }),
    ),
  );
}

export const actionsPage = {
  title: "1 Buttons, Card, Badge, Avatar, Breadcrumb",
  render: () => [
    buttons(false),
    buttons(true),
    row([
      Card({
        label: "build",
        children: [
          Text({ text: "Build #128", weight: "bold" }),
          Text({ text: "All 412 checks passed", tone: "muted" }),
        ],
      }),
      Card({
        label: "flat",
        elevation: "none",
        radius: "sm",
        children: [Text({ text: "Flat, small radius" })],
      }),
    ]),
    row([
      Badge({ label: "default", variant: "default" }),
      Badge({ label: "accent", variant: "accent" }),
      Badge({ label: "success", variant: "success" }),
      Badge({ label: "warning", variant: "warning" }),
      Badge({ label: "danger", variant: "danger" }),
      Badge({ label: "info", variant: "info" }),
      Badge({ label: "count", variant: "count", count: 128 }),
    ]),
    row([
      Avatar({ alt: "Ada Lovelace", initials: "AL", status: "online" }),
      Avatar({ alt: "Grace", initials: "GH", shape: "square", status: "busy" }),
      Avatar({ alt: "Linus", initials: "LT", size: 5 }),
    ]),
    Breadcrumb({
      items: [
        { id: "home", label: "Home", commandId: "noop" },
        { id: "projects", label: "Projects", commandId: "noop" },
        { id: "sytui", label: "SyTUI", current: true },
      ],
    }),
  ],
};
