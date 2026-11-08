import { CATALOGUE_HOST, CATALOGUE_SLOT } from "../catalogue.ts";
import type { DirectInstance } from "../direct/contract.ts";
import { replaceProps } from "../host-actions.ts";
import type {
  ReactHostElement,
  ReactHostNode,
  ReactHostText,
  ReactPrimitiveType,
} from "../host-types.ts";
import { createHostElement, replaceCatalogueProps, replaceSlotProps } from "../renderer.ts";

interface Entry {
  readonly element: ReactHostElement;
  /** The props last applied, to skip an unchanged instance. */
  props: Readonly<Record<string, unknown>>;
}

/**
 * Mirrors a detached direct subtree as the legacy renderer's host records, so the
 * catalogue lowering reads it unchanged. A record lives as long as its instance:
 * action owners and native-node state survive re-lowering exactly as they did in
 * the old reconciler.
 */
export class HostShadow {
  readonly #entries = new WeakMap<DirectInstance, Entry>();
  #nextKey = 1n;

  /** Brings the mirror of `instance` and its subtree up to date. */
  sync(instance: DirectInstance): ReactHostNode {
    if (instance.type === "#text") {
      return { kind: "text", text: instance.text ?? "", parent: null, hidden: instance.hidden };
    }
    let entry = this.#entries.get(instance);
    if (entry === undefined) {
      entry = { element: this.#create(instance), props: instance.props };
      this.#entries.set(instance, entry);
    } else if (entry.props !== instance.props) {
      update(entry.element, instance);
      entry.props = instance.props;
    }
    const element = entry.element;
    element.hidden = instance.hidden;
    element.children.length = 0;
    for (const child of instance.children) attach(element, this.sync(child));
    // A text host owns its content: React made no child fibers for it.
    if (instance.kind === "text" && instance.children.length === 0 && instance.text) {
      attach(element, { kind: "text", text: instance.text, parent: null, hidden: false });
    }
    return element;
  }

  #create(instance: DirectInstance): ReactHostElement {
    const key = `react-${String(this.#nextKey++)}`;
    if (instance.type === CATALOGUE_SLOT || instance.type === CATALOGUE_HOST) {
      const element = createHostElement("view", {}, key);
      update(element, instance);
      return element;
    }
    // The sink admitted this type when it created the instance.
    return createHostElement(instance.type as ReactPrimitiveType, instance.props, key);
  }
}

function update(element: ReactHostElement, instance: DirectInstance): void {
  if (instance.type === CATALOGUE_SLOT) replaceSlotProps(element, instance.props);
  else if (instance.type === CATALOGUE_HOST) replaceCatalogueProps(element, instance.props);
  else replaceProps(element, instance.props);
}

function attach(parent: ReactHostElement, child: ReactHostElement | ReactHostText): void {
  child.parent = parent;
  parent.children.push(child);
}
