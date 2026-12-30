export function overlayScenarios(kit) {
  const { S, h, add, col, options } = kit;
  const {
    Button,
    DialogTrigger,
    Modal,
    Dialog,
    Heading,
    TextField,
    Input,
    TextArea,
    Select,
    SelectValue,
    Popover,
    ListBox,
    Disclosure,
    DisclosurePanel,
  } = S;
  add(
    "Dialog",
    (log) =>
      h(
        "div",
        col,
        h(Button, { onPress: () => log.push("before") }, "before"),
        h(
          DialogTrigger,
          { onOpenChange: (o) => log.push(`open:${o}`) },
          h(Button, { onPress: () => log.push("trigger") }, "Open"),
          h(
            Modal,
            null,
            h(
              Dialog,
              null,
              h(Heading, { slot: "title" }, "Title"),
              h(Button, { onPress: () => log.push("one") }, "one"),
              h(Button, { onPress: () => log.push("two") }, "two"),
            ),
          ),
        ),
        h(Button, { onPress: () => log.push("after") }, "after"),
      ),
    [
      "@focus-first",
      "{Tab}",
      "{Enter}",
      "@focus:button:one",
      "{Space}",
      "{Tab}",
      "{Space}",
      "{Tab}",
      "{Space}",
      "{Shift+Tab}",
      "{Space}",
      "{Escape}",
      "{Space}",
      "{Escape}",
      "{Tab}",
      "{Space}",
    ],
  );

  const dlg = (child) => (log) =>
    h(
      DialogTrigger,
      { defaultOpen: true, onOpenChange: (o) => log.push(`dialog:${o}`) },
      h(Button, null, "Open"),
      h(
        Modal,
        null,
        h(Dialog, null, h(Heading, { slot: "title" }, "T"), child(log), h(Button, null, "ok")),
      ),
    );
  add(
    "Dialog: Escape from a TextField",
    dlg((log) =>
      h(
        TextField,
        {
          "aria-label": "f",
          autoFocus: true,
          defaultValue: "abc",
          onChange: (t) => log.push(`text:${t}`),
        },
        h(Input),
      ),
    ),
    ["x", "{Escape}", "{Escape}"],
  );
  add(
    "Dialog: Escape from a TextArea",
    dlg(() =>
      h(TextField, { "aria-label": "f", autoFocus: true, defaultValue: "abc" }, h(TextArea)),
    ),
    ["{Escape}", "{Escape}"],
  );
  add(
    "Dialog: Escape from a Button",
    dlg(() => h(Button, { autoFocus: true }, "first")),
    ["{Escape}", "{Escape}"],
  );

  add(
    "Select inside Dialog",
    (log) =>
      h(
        DialogTrigger,
        { onOpenChange: (o) => log.push(`dialog:${o}`) },
        h(Button, null, "Open"),
        h(
          Modal,
          null,
          h(
            Dialog,
            null,
            h(Heading, { slot: "title" }, "Title"),
            h(
              Select,
              {
                "aria-label": "s",
                onOpenChange: (o) => log.push(`select:${o}`),
                onSelectionChange: (k) => log.push(`sel:${k}`),
              },
              h(Button, null, h(SelectValue, null)),
              h(Popover, null, h(ListBox, null, ...options())),
            ),
          ),
        ),
      ),
    ["@focus-first", "{Enter}", "@focus:button:s", "{Enter}", "{Escape}", "{Escape}", "{Enter}"],
  );

  add(
    "Disclosure (React Aria docs markup: Heading > Button)",
    (log) =>
      h(
        Disclosure,
        { onExpandedChange: (o) => log.push(`expanded:${o}`) },
        h(Heading, null, h(Button, { slot: "trigger" }, "Details")),
        h(DisclosurePanel, null, "body"),
      ),
    ["@focus-first", "{Enter}", "{Space}", "{ArrowRight}", "{ArrowLeft}", "@click:button:Details"],
  );
  add(
    "Disclosure (Button directly inside)",
    (log) =>
      h(
        Disclosure,
        { onExpandedChange: (o) => log.push(`expanded:${o}`) },
        h(Button, { slot: "trigger" }, "Details"),
        h(DisclosurePanel, null, "body"),
      ),
    ["@focus-first", "{Enter}", "{Space}", "{ArrowRight}", "{ArrowLeft}", "@click:button:Details"],
  );
}
