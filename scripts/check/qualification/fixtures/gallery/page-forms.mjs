// Page 4: Input, Editor, Composer, Checkbox, Switch, Radio(Group), Slider, Select.
import {
  Checkbox,
  Composer,
  Editor,
  Input,
  Radio,
  RadioGroup,
  Select,
  Slider,
  Switch,
} from "sytui/ui";
import { column, row } from "./util.mjs";

export const formsPage = {
  title: "4 Input, Editor, Composer, Checkbox, Switch, Radio, Slider, Select",
  render: () => [
    row([
      Input({ label: "name", value: "Ada Lovelace" }),
      Input({ label: "email", placeholder: "you@example.com" }),
      Input({ label: "token", value: "bad", invalid: true, error: "Too short" }),
      Input({ label: "locked", value: "read only", disabled: true }),
    ]),
    row([
      Editor({ label: "notes", value: "line one\nline two\nline three", height: 4, columns: 36 }),
      Composer({ label: "message", placeholder: "Write a message…", columns: 50, height: 4 }),
    ]),
    row(
      [
        column(
          [
            Checkbox({ label: "Notify me", checked: true }),
            Checkbox({ label: "Unchecked" }),
            Checkbox({ label: "Mixed", indeterminate: true }),
            Checkbox({ label: "Disabled", disabled: true }),
          ],
          0,
        ),
        column(
          [
            Switch({ label: "Dark mode", checked: true }),
            Switch({ label: "Beta features" }),
            Switch({ label: "Disabled", disabled: true }),
          ],
          0,
        ),
        column(
          [
            Radio({ label: "Selected", checked: true }),
            Radio({ label: "Other" }),
            Radio({ label: "Disabled", disabled: true }),
          ],
          0,
        ),
        RadioGroup({
          label: "Plan",
          selectedId: "pro",
          items: [
            { id: "free", label: "Free" },
            { id: "pro", label: "Pro" },
            { id: "team", label: "Team" },
          ],
        }),
      ],
      4,
    ),
    row(
      [
        Slider({ label: "Volume", value: 40, min: 0, max: 100 }),
        Slider({ label: "Disabled", value: 70, min: 0, max: 100, disabled: true }),
      ],
      4,
    ),
    row(
      [
        Select({
          label: "Region",
          selectedId: "eu",
          items: [
            { id: "us", label: "US East" },
            { id: "eu", label: "EU West" },
            { id: "ap", label: "Asia Pacific" },
          ],
        }),
      ],
      4,
    ),
  ],
};
