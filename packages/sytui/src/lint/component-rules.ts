/** Rules about the components of the framework: their look, their sizes and their names. */
import {
  attribute,
  child,
  childElements,
  classesOf,
  classNamesOf,
  elementName,
  frameworkImports,
  hasSpread,
  list,
  nameOf,
  rule,
  utilityOf,
  type Node,
  type Rule,
} from "./ast.ts";

const FOCUSABLE = new Set(
  "Button ToggleButton Link Checkbox Switch Radio Tab Tag Input TextArea ListBoxItem MenuItem GridListItem TreeItem Row Cell SliderThumb ColorThumb ColorArea CalendarCell DateSegment".split(
    " ",
  ),
);

/**
 * A string `className` adds to a component's classes; a function replaces them. Replacing is how a
 * component is restyled on purpose, so only the loss of every focus cue is reported.
 */
const focusLost = rule("a className function that drops the focus ring", (context) => {
  const imports = frameworkImports();
  return {
    ImportDeclaration: imports.visitor,
    JSXOpeningElement(node) {
      const name = imports.imported(nameOf(child(node, "name")));
      const found = attribute(node, "className");
      const { fn } = classNamesOf(node);
      if (name === undefined || !FOCUSABLE.has(name) || found === undefined || fn === undefined) {
        return;
      }
      const param = list(fn, "params")[0];
      const source = context.sourceCode.getText(fn);
      // A whole values object that is passed on may carry the default with it.
      const passedOn = param?.type === "Identifier" && !source.includes(`${nameOf(param)}.`);
      if (passedOn || source.includes("defaultClassName") || /focus/iu.test(source)) return;
      context.report({
        node: found,
        message: `This className function replaces the look of <${name}>, so nothing shows that it has keyboard focus. Pass a string, which adds to the look, or start from defaultClassName.`,
      });
    },
  };
});

const SIZED = new Set(["Button", "ToggleButton", "Tab", "Input", "Group", "Select", "DateInput"]);
const HEIGHT = /^(?:h|min-h|max-h|size|py|pt|pb|p)-(?!0$)/u;

const noControlHeight = rule("a height or vertical padding on a control", (context) => {
  const imports = frameworkImports();
  return {
    ImportDeclaration: imports.visitor,
    JSXOpeningElement(node) {
      const name = imports.imported(nameOf(child(node, "name")));
      if (name === undefined || !SIZED.has(name)) return;
      const bad = classesOf(classNamesOf(node)).filter((token) => HEIGHT.test(utilityOf(token)));
      if (bad.length === 0) return;
      context.report({
        node,
        message: `"${bad.join(" ")}" on <${name}>: the height of a control comes from size="small" | "default" | "large" | "icon". A class here can hide the label.`,
      });
    },
  };
});

/** The height a literal `size` names; `icon` is as tall as `default`. */
function literalSize(element: Node): string | undefined {
  const size = attribute(child(element, "openingElement"), "size");
  if (size === undefined) return "default";
  const value = nameOf(child(size, "value"));
  return value === "icon" ? "default" : value;
}

const oneSizePerRow = rule("controls of different sizes in one row", (context) => {
  const imports = frameworkImports();
  return {
    ImportDeclaration: imports.visitor,
    JSXElement(node) {
      const open = child(node, "openingElement");
      if (open === undefined) return;
      const classes = classesOf(classNamesOf(open));
      const row =
        imports.imported(elementName(node)) === "Toolbar" ||
        classes.includes("flex-row") ||
        (classes.includes("flex") && !classes.includes("flex-col"));
      if (!row) return;
      const sizes = childElements(node).flatMap((entry) => {
        const name = imports.imported(elementName(entry));
        const size = name === undefined || !SIZED.has(name) ? undefined : literalSize(entry);
        return size === undefined ? [] : [{ name, size }];
      });
      if (new Set(sizes.map((entry) => entry.size)).size < 2) return;
      context.report({
        node: open,
        message: `Controls of different sizes in one row: ${sizes.map((entry) => `${entry.name} ${entry.size}`).join(", ")}. Give them the same size.`,
      });
    },
  };
});

const NAMED_BY_TEXT = new Set(["Button", "ToggleButton", "Checkbox", "Switch"]);
const NEEDS_NAME = new Set([
  ...NAMED_BY_TEXT,
  ..."TextField SearchField NumberField Select ComboBox Table TabList ListBox GridList Menu Tree Toolbar RadioGroup CheckboxGroup Slider Meter ProgressBar Dialog".split(
    " ",
  ),
]);
/** Parents that name these parts themselves. */
const NAMING_PARENTS = new Set(
  "ComboBox Select Popover DatePicker DateRangePicker NumberField SearchField MenuTrigger Autocomplete SubmenuTrigger".split(
    " ",
  ),
);
const NAMED_BY_PARENT = new Set(["ListBox", "Dialog", "Menu", "Button"]);

const hasText = (element: Node): boolean =>
  list(element, "children").some((entry) => {
    if (entry.type === "JSXText") return String(entry.value).trim() !== "";
    if (entry.type === "JSXElement") return hasText(entry);
    return (
      entry.type === "JSXExpressionContainer" &&
      child(entry, "expression")?.type !== "JSXEmptyExpression"
    );
  });

/** A function child builds its elements from state, so what it labels cannot be read here. */
const rendersByFunction = (element: Node): boolean =>
  list(element, "children").some(
    (entry) => child(entry, "expression")?.type.endsWith("FunctionExpression") === true,
  );

const hasLabel = (element: Node): boolean =>
  childElements(element).some(
    (entry) => /^(?:Label|Heading)$/u.test(elementName(entry) ?? "") || hasLabel(entry),
  );

const nameControls = rule("a control without a name", (context) => {
  const imports = frameworkImports();
  const insideNaming = (node: Node): boolean => {
    for (let parent = node.parent; parent; parent = parent.parent) {
      if (parent.type !== "JSXElement") continue;
      if (NAMING_PARENTS.has(imports.imported(elementName(parent)) ?? "")) return true;
    }
    return false;
  };
  return {
    ImportDeclaration: imports.visitor,
    JSXElement(node) {
      const open = child(node, "openingElement");
      const name = imports.imported(elementName(node));
      if (open === undefined || name === undefined || !NEEDS_NAME.has(name) || hasSpread(open)) {
        return;
      }
      if (["aria-label", "aria-labelledby", "slot"].some((prop) => attribute(open, prop))) return;
      if (NAMED_BY_PARENT.has(name) && insideNaming(node)) return;
      const byText = NAMED_BY_TEXT.has(name);
      if (byText ? hasText(node) : hasLabel(node) || rendersByFunction(node)) return;
      context.report({
        node: open,
        message: `<${name}> has no name for tests and screen readers. Add aria-label="..." or ${byText ? "a text label" : "a <Label> child"}.`,
      });
    },
  };
});

export const componentRules: Readonly<Record<string, Rule>> = {
  "focus-lost": focusLost,
  "no-control-height": noControlHeight,
  "one-size-per-row": oneSizePerRow,
  "name-controls": nameControls,
};
