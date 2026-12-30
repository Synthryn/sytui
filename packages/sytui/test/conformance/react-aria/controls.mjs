export function choiceScenarios(kit) {
  const { S, h, add, col, items } = kit;
  const {
    RadioGroup,
    Radio,
    Checkbox,
    CheckboxGroup,
    Switch,
    Slider,
    SliderTrack,
    SliderThumb,
    Button,
  } = S;
  add(
    "RadioGroup",
    (log) =>
      h(
        "div",
        col,
        h(
          RadioGroup,
          { "aria-label": "r", onChange: (v) => log.push(`value:${v}`) },
          ...items.slice(0, 3).map((n) => h(Radio, { key: n, value: n }, n)),
        ),
        h(Button, null, "next"),
      ),
    [
      "@focus-first",
      "{Space}",
      "{ArrowDown}",
      "{ArrowRight}",
      "{ArrowDown}",
      "{ArrowUp}",
      "{ArrowLeft}",
      "{Tab}",
      "{Shift+Tab}",
      "@click:radio:alpha",
    ],
  );

  add(
    "Checkbox and Switch",
    (log) =>
      h(
        "div",
        col,
        h(Checkbox, { onChange: (v) => log.push(`checkbox:${v}`) }, "accept"),
        h(Switch, { onChange: (v) => log.push(`switch:${v}`) }, "notify"),
      ),
    ["@focus-first", "{Space}", "{Enter}", "{Tab}", "{Space}", "{Enter}", "@click:checkbox:accept"],
  );

  add(
    "CheckboxGroup",
    (log) =>
      h(
        CheckboxGroup,
        { "aria-label": "cg", onChange: (v) => log.push(`values:${[...v].join("+")}`) },
        ...items.slice(0, 3).map((n) => h(Checkbox, { key: n, value: n }, n)),
      ),
    [
      "@focus-first",
      "{Space}",
      "{ArrowDown}",
      "{Tab}",
      "{Space}",
      "{Tab}",
      "{Space}",
      "{Shift+Tab}",
      "{Space}",
    ],
  );

  add(
    "Slider",
    (log) =>
      h(
        Slider,
        {
          "aria-label": "s",
          defaultValue: 50,
          minValue: 0,
          maxValue: 100,
          step: 1,
          onChange: (v) => log.push(`v:${v}`),
        },
        h(SliderTrack, null, h(SliderThumb, null)),
      ),
    [
      "@focus-first",
      "{ArrowRight}",
      "{ArrowUp}",
      "{ArrowLeft}{ArrowLeft}",
      "{ArrowDown}",
      "{PageUp}",
      "{PageDown}",
      "{Shift+ArrowRight}",
      "{Home}",
      "{End}",
    ],
  );
}

export function selectScenarios(kit) {
  const { S, h, add, col, select, options } = kit;
  const { ComboBox, Input, ListBox, Button, Popover } = S;
  add("Select", select, [
    "@focus-first",
    "c",
    "@wait:1300",
    "{Enter}",
    "{ArrowDown}",
    "{Enter}",
    "{Space}",
    "{Escape}",
    "{ArrowDown}",
    "e",
    "{Enter}",
    "{ArrowUp}",
    "{Escape}",
    "{Alt+ArrowDown}",
    "{Escape}",
  ]);
  add("Select: Space right after a type-ahead letter", select, [
    "@focus-first",
    "c{Space}",
    "@wait:1300",
    "{Space}",
  ]);
  add("Select: Tab while open", select, [
    "@focus-first",
    "{Enter}",
    "{ArrowDown}",
    "{Tab}",
    "{Space}",
  ]);
  add("Select: closed arrows", select, [
    "@focus-first",
    "{ArrowRight}",
    "{ArrowRight}",
    "{ArrowLeft}",
    "{Tab}",
    "{Space}",
  ]);

  add(
    "ComboBox",
    (log) =>
      h(
        "div",
        col,
        h(
          ComboBox,
          {
            "aria-label": "c",
            onOpenChange: (o) => log.push(`open:${o}`),
            onSelectionChange: (k) => log.push(`sel:${k}`),
            onInputChange: (v) => log.push(`input:${v}`),
          },
          h(Input, null),
          h(Popover, null, h(ListBox, null, ...options())),
        ),
        h(Button, { onPress: () => log.push("next") }, "next"),
      ),
    [
      "@focus-first",
      "{ArrowDown}",
      "{ArrowDown}",
      "{Enter}",
      "@clear",
      "ch",
      "{Enter}",
      "@clear",
      "de",
      "{Escape}",
      "{Escape}",
      "{Alt+ArrowDown}",
      "{Escape}",
      "{ArrowUp}",
      "{Escape}",
      "b",
      "{Tab}",
      "{Space}",
    ],
  );
}
