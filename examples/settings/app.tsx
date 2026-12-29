// A settings form: named fields, a required one, and a submit that receives the values.
import { type ReactElement, useState } from "react";
import { Button, Checkbox, FieldError, Form, Input, Label, TextField } from "@synthryn/sytui";

export interface Settings {
  readonly name: string;
  readonly notify: boolean;
}

export function SettingsForm({
  onSave,
}: {
  readonly onSave: (settings: Settings) => void;
}): ReactElement {
  const [name, setName] = useState("");
  const [notify, setNotify] = useState(true);
  const [saved, setSaved] = useState<string | null>(null);

  return (
    <div className="flex flex-col h-full w-full p-1 bg-background text-foreground">
      <Form
        aria-label="Settings"
        className="flex flex-col gap-1 w-[40ch]"
        onSubmit={() => {
          onSave({ name, notify });
          setSaved(name);
        }}
      >
        <TextField name="name" value={name} onChange={setName} isRequired autoFocus>
          <Label>Name</Label>
          <Input />
          <FieldError />
        </TextField>
        <Checkbox name="notify" isSelected={notify} onChange={setNotify}>
          Send notifications
        </Checkbox>
        <div className="flex flex-row justify-end gap-[1ch]">
          <Button
            variant="secondary"
            onPress={() => {
              setName("");
              setNotify(true);
              setSaved(null);
            }}
          >
            Reset
          </Button>
          <Button type="submit">Save</Button>
        </div>
      </Form>
      {saved === null ? null : <span role="status">{`Saved for ${saved}`}</span>}
    </div>
  );
}
