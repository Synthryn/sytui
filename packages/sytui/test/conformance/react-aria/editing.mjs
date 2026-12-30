export function editingScenarios(kit) {
  const { S, h, add, col } = kit;
  const { TextField, Input, TextArea, Button } = S;
  // Text editing. One step per case so the value after each command is in the trace.
  const S1 = "hello brave new world";
  const M = "line one\nline two is longer\nthree";
  const field = (initial) => (log) =>
    h(
      "div",
      col,
      h(
        TextField,
        {
          "aria-label": "f",
          autoFocus: true,
          defaultValue: initial,
          onChange: (v) => log.push(`v:${v}`),
        },
        h(Input),
      ),
      h(Button, null, "next"),
    );
  const area = (initial) => (log) =>
    h(
      "div",
      col,
      h(
        TextField,
        {
          "aria-label": "f",
          autoFocus: true,
          defaultValue: initial,
          onChange: (v) => log.push(`v:${v}`),
        },
        h(TextArea, { rows: 5 }),
      ),
      h(Button, null, "next"),
    );
  const edit = (name, make, keys) => add(`Edit: ${name}`, make, [keys]);
  for (const [name, keys] of [
    ["caret after autofocus", "|"],
    ["Home", "{Home}|"],
    ["End", "{Home}{End}|"],
    ["ArrowLeft", "{ArrowLeft}|"],
    ["Ctrl+ArrowLeft", "{Ctrl+ArrowLeft}|"],
    ["Ctrl+ArrowRight from start", "{Home}{Ctrl+ArrowRight}|"],
    ["Backspace", "{Backspace}"],
    ["Delete at start", "{Home}{Delete}"],
    ["Ctrl+Delete at start", "{Home}{Ctrl+Delete}"],
    ["Ctrl+a then Backspace (select all)", "{Ctrl+a}{Backspace}"],
    ["Ctrl+a then caret", "{Ctrl+a}|"],
    ["Shift+ArrowLeft x3 then X", "{Shift+ArrowLeft}{Shift+ArrowLeft}{Shift+ArrowLeft}X"],
    ["Shift+Home then X", "{Shift+Home}X"],
    ["Shift+End from start then X", "{Home}{Shift+End}X"],
    ["Ctrl+Shift+ArrowLeft then X", "{Ctrl+Shift+ArrowLeft}X"],
    [
      "selection then ArrowLeft collapses",
      "{Shift+ArrowLeft}{Shift+ArrowLeft}{Shift+ArrowLeft}{ArrowLeft}|",
    ],
    [
      "selection then ArrowRight collapses",
      "{Shift+ArrowLeft}{Shift+ArrowLeft}{Shift+ArrowLeft}{ArrowRight}|",
    ],
    ["type then Ctrl+z", " abc{Ctrl+z}"],
    ["type, Ctrl+z, Ctrl+y", " abc{Ctrl+z}{Ctrl+y}"],
    ["Backspace x2 then Ctrl+z", "{Backspace}{Backspace}{Ctrl+z}"],
    ["Ctrl+e from start", "{Home}{Ctrl+e}|"],
    ["Ctrl+k from middle", "{Ctrl+ArrowLeft}{Ctrl+k}"],
    ["Ctrl+u", "{Ctrl+u}"],
    ["Ctrl+w", "{Ctrl+w}"],
    ["Enter in single-line", "{Enter}|"],
    ["Tab leaves", "{Tab}|"],
  ])
    edit(name, field(S1), keys);
  add("Edit: click on character 6 then caret", field(S1), [`@clickchar:${S1}:6`, "|"]);
  for (const [name, keys] of [
    ["TA caret after autofocus", "|"],
    ["TA Enter", "{Enter}|"],
    ["TA ArrowUp", "{ArrowUp}|"],
    ["TA ArrowUp x2", "{ArrowUp}{ArrowUp}|"],
    ["TA ArrowUp at first line", "{ArrowUp}{ArrowUp}{ArrowUp}|"],
    ["TA Home after Up", "{ArrowUp}{Home}|"],
    ["TA End after Up", "{ArrowUp}{End}|"],
    ["TA Shift+Home after Up then X", "{ArrowUp}{Shift+Home}X"],
    ["TA Ctrl+Home", "{Ctrl+Home}|"],
    ["TA Ctrl+End", "{Ctrl+Home}{Ctrl+End}|"],
    ["TA Ctrl+a then Backspace", "{Ctrl+a}{Backspace}"],
    ["TA Shift+ArrowUp then X", "{Shift+ArrowUp}X"],
    ["TA PageUp", "{PageUp}|"],
    ["TA PageDown from top", "{Ctrl+Home}{PageDown}|"],
    ["TA Tab", "{Tab}|"],
  ])
    edit(name, area(M), name.includes("caret after autofocus") ? keys : `{Ctrl+End}${keys}`);
  // The other "edit" cases send their keys in one read. These send one key per step, as a person types.
  add("Edit: typed one key at a time, then Ctrl+z twice", field(S1), [
    " ",
    "a",
    "b",
    "c",
    "{Ctrl+z}",
    "{Ctrl+z}",
  ]);
  add("Edit: Backspace three times, one at a time, then Ctrl+z", field(S1), [
    "{Backspace}",
    "{Backspace}",
    "{Backspace}",
    "{Ctrl+z}",
  ]);
  add("Edit: the platform's select-all, then X", field(S1), ["@selectall", "X"]);
}
