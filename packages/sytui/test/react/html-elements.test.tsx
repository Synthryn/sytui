import { createElement } from "react";
import { describe, expect, it } from "vitest";
import { createHarness, scriptedPolicy } from "./direct-helpers.ts";
import { hostElementOf } from "../../src/react/direct/html.ts";
import { styleEvidenceOf } from "../../src/react/direct/style-evidence.ts";

const REJECTED = {
  script: "no component for it",
  style: "className",
  iframe: "<TerminalSurface>",
  video: "<Image>",
  audio: "no component for it",
  canvas: "<Canvas>",
  svg: "<Canvas>",
  object: "<Image>",
  embed: "<TerminalSurface>",
} as const;

describe("HTML element vocabulary", () => {
  it("renders a page written only in HTML tags", () => {
    const h = createHarness();
    h.root.render(
      <main className="p-1">
        <h1>Title</h1>
        <p>
          Hello <b>bold</b> world
        </p>
        <ul>
          <li>one</li>
        </ul>
        <button id="go" onClick={() => undefined} disabled>
          Go
        </button>
        <input id="name" value="x" />
        <dialog>closed</dialog>
        <progress value={0.5} />
        <hr />
      </main>,
    );
    const lines = h.lines(h.take());
    expect(h.errors).toEqual([]);
    expect(lines).toEqual([
      "create-root n1",
      "create-view n2 in n1",
      "prop n2 role=main",
      "create-view n3 in n2",
      "prop n3 role=heading",
      "prop n3 aria-level=1",
      'create-text n4 in n3 "Title"',
      "prop n4 looseText=true",
      "create-view n5 in n2",
      'create-text n6 in n5 "Hello "',
      "prop n6 looseText=true",
      "create-view n7 in n5",
      'create-text n8 in n7 "bold"',
      "prop n8 looseText=true",
      'create-text n9 in n5 " world"',
      "prop n9 looseText=true",
      "create-view n10 in n2",
      "prop n10 role=list",
      "create-view n11 in n10",
      "prop n11 role=listitem",
      'create-text n12 in n11 "one"',
      "prop n12 looseText=true",
      "create-view n13 in n2",
      "prop n13 role=button",
      "prop n13 tabIndex=0",
      "prop n13 isDisabled=true",
      "prop n13 actionable=true",
      'create-text n14 in n13 "Go"',
      "prop n14 looseText=true",
      'create-text n15 in n2 "x"',
      "prop n15 value=x",
      "prop n15 aria-required=false",
      "prop n15 inputFocused=false",
      "prop n15 semanticRole=textbox",
      "prop n15 semanticValue=x",
      "create-view n16 in n2",
      "prop n16 role=dialog",
      'create-text n17 in n16 "closed"',
      "prop n17 looseText=true",
      'create-text n18 in n2 "[#####-----] 50%"',
      "prop n18 role=progressbar",
      "prop n18 aria-valuenow=1",
      "prop n18 aria-valuemin=0",
      "prop n18 aria-valuemax=1",
      "create-view n19 in n2",
      "prop n19 role=separator",
      "commit 1",
    ]);
  });

  it("puts the tag's default utilities before the author's and hides a closed dialog", () => {
    const { policy, primed } = scriptedPolicy();
    const h = createHarness({ classPolicy: policy });
    h.root.render(
      <div>
        <h2 className="p-1">t</h2>
        <dialog>closed</dialog>
        <dialog open>open</dialog>
      </div>,
    );
    h.take();
    expect(primed.flat().toSorted()).toEqual([
      "block",
      "hidden",
      "min-w-0 break-words font-bold p-1",
    ]);
  });

  it.each(Object.entries(REJECTED))(
    "rejects <%s> naming the element and the SyTUI way",
    (tag, hint) => {
      const h = createHarness();
      h.root.render(createElement("div", null, createElement(tag)));
      h.take();
      const message = String(h.errors[0]);
      expect(message).toContain(`<${tag}>`);
      expect(message).toContain(hint);
    },
  );
});

const evidence = (type: string, props: Record<string, unknown>) =>
  styleEvidenceOf(hostElementOf(type, props).props);

describe("evidence for required:, optional: and open:", () => {
  it("says whether an input or textarea is required", () => {
    expect(evidence("input", { required: true })?.aria).toContainEqual({
      key: "required",
      value: "true",
    });
    expect(evidence("textarea", {})?.aria).toContainEqual({ key: "required", value: "false" });
  });

  it("reads an empty data attribute and a boolean open as set", () => {
    expect(evidence("div", { "data-open": "" })?.data).toEqual([{ key: "open", value: "" }]);
    expect(evidence("details", { open: true })?.expanded).toBe(true);
  });
});
