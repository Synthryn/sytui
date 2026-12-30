export function formScenarios(kit) {
  const { S, h, add, React, submit, field, send, clear, items } = kit;
  const {
    Form,
    TextField,
    TextArea,
    Input,
    Label,
    Text,
    FieldError,
    Button,
    Checkbox,
    CheckboxGroup,
    RadioGroup,
    Radio,
    Select,
    SelectValue,
    Popover,
    ListBox,
    ListBoxItem,
  } = S;
  // ---- E7 forms
  add(
    "Form native: required",
    (log) =>
      h(
        Form,
        { onSubmit: submit(log) },
        field("user", { isRequired: true }),
        field("mail", { isRequired: true }),
        send,
      ),
    ["@focus:textbox:user", "{Enter}", "a", "{Tab}", "{Tab}", "{Enter}", "b", "{Enter}"],
  );
  add(
    "Form native: validate timing",
    (log) =>
      h(
        Form,
        { onSubmit: submit(log) },
        field("user", { validate: (v) => (v.length < 3 ? "too short" : null) }),
        send,
      ),
    ["@focus:textbox:user", "ab", "{Tab}", "{Shift+Tab}{End}", "c", "{Tab}", "{Enter}"],
  );
  add(
    "Form aria: validate timing",
    (log) =>
      h(
        Form,
        { validationBehavior: "aria", onSubmit: submit(log) },
        field("user", { validate: (v) => (v.length < 3 ? "too short" : null) }),
        send,
      ),
    ["@focus:textbox:user", "a", "{Enter}", "bc", "{Enter}"],
  );
  const Server = ({ log }) => {
    const [errors, set] = React.useState({});
    return h(
      Form,
      {
        validationErrors: errors,
        onSubmit: submit(log, (d) => set(d.user === "bob" ? { user: "name taken" } : {})),
      },
      field("user", { defaultValue: "bob" }),
      send,
    );
  };
  add("Form native: server error, submit again unchanged", (log) => h(Server, { log }), [
    "@focus:button:send",
    "{Enter}",
    "@focus:button:send",
    "{Enter}",
    "@focus:button:send",
    "{Enter}",
    "@focus:button:send",
    "{Enter}",
  ]);
  add("Form native: server error, then edit", (log) => h(Server, { log }), [
    "@focus:textbox:user",
    "{Enter}",
    "{End}x",
    "{Tab}",
    "{Enter}",
  ]);
  const ServerAria = ({ log }) => {
    const [errors, set] = React.useState({});
    return h(
      Form,
      {
        validationBehavior: "aria",
        validationErrors: errors,
        onSubmit: submit(log, (d) => set(d.user === "bob" ? { user: "name taken" } : {})),
      },
      field("user", { defaultValue: "bob" }),
      send,
    );
  };
  add("Form aria: server error, then edit and resubmit", (log) => h(ServerAria, { log }), [
    "@focus:textbox:user",
    "{Enter}",
    "{End}x",
    "{Backspace}",
    "{Enter}",
    "{End}y",
    "{Tab}",
  ]);
  add(
    "Form native: disabled required field",
    (log) =>
      h(
        Form,
        { onSubmit: submit(log) },
        field("locked", { isRequired: true, isDisabled: true }),
        field("user", { defaultValue: "u" }),
        send,
      ),
    ["@focus:button:send", "{Enter}"],
  );
  add(
    "Form native: disabled field with value",
    (log) =>
      h(
        Form,
        { onSubmit: submit(log) },
        field("locked", { isDisabled: true, defaultValue: "L" }),
        field("user", { defaultValue: "u" }),
        send,
      ),
    ["@focus:button:send", "{Enter}"],
  );
  add(
    "Form native: read-only required field",
    (log) =>
      h(
        Form,
        { onSubmit: submit(log) },
        field("fixed", { isRequired: true, isReadOnly: true }),
        field("user", { defaultValue: "u" }),
        send,
      ),
    ["@focus:button:send", "{Enter}"],
  );
  const Late = ({ log }) => {
    const [on, set] = React.useState(false);
    return h(
      Form,
      { onSubmit: submit(log) },
      h(Button, { key: "add", onPress: () => set(true) }, "add"),
      on ? field("first", { isRequired: true }) : null,
      field("second", { isRequired: true }),
      send,
    );
  };
  add("Form native: field added later, first invalid gets focus", (log) => h(Late, { log }), [
    "@focus:button:add",
    "{Enter}",
    "@focus:button:send",
    "{Enter}",
  ]);
  const Ctl = ({ log }) => {
    const [v, set] = React.useState("u");
    return h(
      Form,
      { onSubmit: submit(log), onReset: () => log.push("reset") },
      field("user", { value: v, onChange: set }),
      send,
      clear,
    );
  };
  add("Form: reset with a controlled field", (log) => h(Ctl, { log }), [
    "@focus:textbox:user",
    "{End}x",
    "@focus:button:reset",
    "{Enter}",
  ]);
  add(
    "Form: reset",
    (log) =>
      h(
        Form,
        { onSubmit: submit(log), onReset: () => log.push("reset") },
        field("user", { isRequired: true, defaultValue: "u" }),
        send,
        clear,
      ),
    ["@focus:textbox:user", "@clear", "{Enter}", "@focus:button:reset", "{Enter}"],
  );
  add(
    "Form native: required CheckboxGroup",
    (log) =>
      h(
        Form,
        { onSubmit: submit(log) },
        h(
          CheckboxGroup,
          { name: "pick", isRequired: true },
          h(Label, null, "pick"),
          ...items.slice(0, 2).map((n) => h(Checkbox, { key: n, value: n }, n)),
          h(FieldError),
        ),
        send,
      ),
    [
      "@focus:button:send",
      "{Enter}",
      "@focus:checkbox:alpha",
      "{Space}",
      "@focus:button:send",
      "{Enter}",
    ],
  );
  add(
    "Form native: required RadioGroup",
    (log) =>
      h(
        Form,
        { onSubmit: submit(log) },
        h(
          RadioGroup,
          { name: "pick", isRequired: true },
          h(Label, null, "pick"),
          ...items.slice(0, 2).map((n) => h(Radio, { key: n, value: n }, n)),
          h(FieldError),
        ),
        send,
      ),
    ["@focus:button:send", "{Enter}"],
  );
  add(
    "Form native: required Checkbox",
    (log) =>
      h(
        Form,
        { onSubmit: submit(log) },
        h(Checkbox, { name: "terms", value: "yes", isRequired: true }, "terms"),
        send,
      ),
    ["@focus:button:send", "{Enter}"],
  );
  add(
    "Form native: required Select",
    (log) =>
      h(
        Form,
        { onSubmit: submit(log) },
        h(
          Select,
          { name: "pick", isRequired: true },
          h(Label, null, "pick"),
          h(Button, null, h(SelectValue)),
          h(
            Popover,
            null,
            h(ListBox, null, ...items.slice(0, 3).map((n) => h(ListBoxItem, { key: n, id: n }, n))),
          ),
          h(FieldError),
        ),
        send,
      ),
    ["@focus:button:send", "{Enter}"],
  );
  add(
    "Form: Enter in a TextArea",
    (log) =>
      h(
        Form,
        { onSubmit: submit(log) },
        h(TextField, { name: "note" }, h(Label, null, "note"), h(TextArea)),
        send,
      ),
    ["@focus:textbox:note", "a{Enter}b"],
  );
  add(
    "Form: typed and Enter in one step",
    (log) => h(Form, { onSubmit: submit(log) }, field("user", {}), send),
    ["@focus:textbox:user", "abc{Enter}", "d{Enter}"],
  );
  add(
    "Field: description and error describe the control",
    () =>
      h(
        TextField,
        { isInvalid: true, "aria-describedby": undefined },
        h(Label, null, "user"),
        h(Input),
        h(Text, { slot: "description" }, "your login"),
        h(FieldError, null, "bad name"),
      ),
    ["@focus:textbox:user"],
  );
}
