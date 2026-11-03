// Page 7: ConfirmDialog in destructive and permission severities.
import { ConfirmDialog, Text } from "sytui/ui";

export const confirmPage = {
  title: "7 ConfirmDialog",
  render: () => [
    Text({ text: "Background content", tone: "muted" }),
    ConfirmDialog({
      title: "Delete release?",
      message: "This cannot be undone.",
      details: ["release-2.4", "412 artifacts"],
      severity: "destructive",
      tone: "danger",
      open: true,
      columns: 56,
      placementColumn: 24,
      placementRow: 8,
    }),
  ],
};
