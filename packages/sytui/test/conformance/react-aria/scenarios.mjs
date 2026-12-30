// One tree and one key script per scenario, mounted with SyTUI here and with React Aria Components
// when the reference traces were recorded. Each step is one of:
//   "{Tab}", "{Shift+ArrowDown}", "abc"   keys, in the testing API's `user.keyboard` syntax
//   "@focus-first"       Tab once: the first stop shows focus
//   "@clear"             empty the focused single-line field
//   "@selectall"         select all, as the platform does it
//   "@click:role:name"   primary click; "@click+shift:", "@click+ctrl:" hold a modifier
//   "@dblclick:role:name", "@hover:role:name", "@clickcorner"
//   "@focus:role:name"   Tab until that element has focus
//   "@clickchar:text:n"  primary click on character n of the field showing `text`
//   "@wait:ms"           time passes
import { choiceScenarios, selectScenarios } from "./controls.mjs";
import { listScenarios } from "./collections.mjs";
import { editingScenarios } from "./editing.mjs";
import { formScenarios } from "./forms.mjs";
import { groupScenarios, tagScenarios } from "./form-controls.mjs";
import { gridScenarios, searchScenarios } from "./grid-search.mjs";
import { createKit } from "./kit.mjs";
import { overlayScenarios } from "./overlays.mjs";
import { pointerScenarios } from "./pointer.mjs";
import { tableScenarios, treeScenarios } from "./structures.mjs";

const SUITES = {
  components: [
    listScenarios,
    choiceScenarios,
    selectScenarios,
    overlayScenarios,
    treeScenarios,
    tableScenarios,
    editingScenarios,
    pointerScenarios,
  ],
  forms: [formScenarios, groupScenarios, tagScenarios, gridScenarios, searchScenarios],
};

/** The scenarios of one suite; `log` receives what the handlers report. */
export function scenarios(suite, S, React, log) {
  const list = [];
  const kit = createKit(S, React, log, list);
  for (const family of SUITES[suite]) family(kit);
  return list;
}
