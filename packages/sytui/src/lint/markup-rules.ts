/** Rules about HTML tags that behave differently from a browser. */
import { attribute, child, nameOf, rule, tagOf, type Rule } from "./ast.ts";

const INERT: Readonly<Record<string, string>> = { select: "Select", details: "Disclosure" };

const noInertTag = rule("a tag or prop without its browser behaviour", (context) => ({
  JSXOpeningElement(node) {
    const written = nameOf(child(node, "name"));
    const use = INERT[written ?? ""];
    if (use !== undefined) {
      context.report({
        node,
        message: `<${written}> does not open or close here; its content stands on the page. Use ${use}.`,
      });
      return;
    }
    if (written !== "Input" && written !== "TextArea") return;
    const field = child(node.parent?.parent ?? undefined, "openingElement");
    if (
      attribute(node, "defaultValue") &&
      nameOf(child(field, "name"))?.endsWith("Field") === true
    ) {
      context.report({
        node,
        message: `defaultValue on <${written}> is ignored inside a field. Put it on the field.`,
      });
    }
  },
}));

const CONTROL_TAGS: Readonly<Record<string, string>> = {
  button: "Button",
  input: "TextField with an Input child, Checkbox or Switch",
  textarea: "TextField with a TextArea child",
};
const ROLES: Readonly<Record<string, string>> = {
  button: "Button",
  checkbox: "Checkbox",
  switch: "Switch",
  tab: "Tabs",
  tablist: "Tabs",
  radio: "RadioGroup",
  radiogroup: "RadioGroup",
  slider: "Slider",
  dialog: "Dialog inside Modal",
  listbox: "ListBox",
  option: "ListBox",
  menu: "Menu",
  menuitem: "Menu",
  combobox: "ComboBox or Select",
  toolbar: "Toolbar",
  grid: "Table",
  tree: "Tree",
};

const useComponent = rule("a hand-made control the framework already ships", (context) => ({
  JSXOpeningElement(node) {
    const tag = tagOf(node);
    if (tag === undefined) return;
    const role = nameOf(child(attribute(node, "role"), "value"));
    const use = CONTROL_TAGS[tag] ?? ROLES[role ?? ""];
    if (use !== undefined) {
      context.report({
        node,
        message: `<${tag}${role === undefined ? "" : ` role="${role}"`}> has no focus ring, no states and no size of its own. Use ${use} from the package.`,
      });
      return;
    }
    const pressed = attribute(node, "onClick") ?? attribute(node, "onPress");
    if (pressed && !attribute(node, "tabIndex") && !(tag === "a" && attribute(node, "href"))) {
      context.report({
        node,
        message: `The keyboard cannot reach this <${tag}>. Use ${tag === "a" ? "Link" : "Button"} from the package.`,
      });
    }
  },
}));

export const markupRules: Readonly<Record<string, Rule>> = {
  "no-inert-tag": noInertTag,
  "use-component": useComponent,
};
