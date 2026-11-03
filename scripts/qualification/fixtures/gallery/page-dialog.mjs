// Page 6: modal Dialog over page content.
import { Button, Card, Dialog, Text } from "sytui/ui";
import { column, row } from "./util.mjs";

export const dialogPage = {
  title: "6 Dialog (modal)",
  render: () => [
    Card({ label: "behind", children: [Text({ text: "Page content behind the dialog" })] }),
    Dialog({
      label: "Rename project",
      open: true,
      modal: true,
      layer: "modal",
      title: Text({ text: "Rename project", weight: "bold" }),
      description: "Choose a new name for this project",
      columns: 56,
      placementColumn: 24,
      placementRow: 8,
      children: column([
        Text({ text: "Projects are renamed everywhere they are referenced." }),
        row([
          Button({ label: "cancel", commandId: "noop", children: Text({ text: "Cancel" }) }),
          Button({
            label: "save",
            variant: "primary",
            commandId: "noop",
            children: Text({ text: "Save" }),
          }),
        ]),
      ]),
    }),
  ],
};
