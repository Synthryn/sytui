import type { DirectInstance } from "./contract.ts";
import { hostElementOf } from "./html.ts";
import { MAX_DEPTH, ReactHostError } from "../host-props.ts";
import { ElementRoom, tooDeep } from "./element-room.ts";
import { ownerStackOf } from "./owner-stack.ts";
import { focusAtMount, publicInstanceOf } from "./public-instance.ts";
import type { DirectSink } from "./sink.ts";

type Props = Readonly<Record<string, unknown>>;
/** How many host elements stand around the one React builds. */
export type DirectHostContext = Readonly<{ depth: number }>;

const HOST_CONTEXTS: readonly DirectHostContext[] = Array.from(
  { length: MAX_DEPTH + 1 },
  (_, depth) => Object.freeze({ depth }),
);
const ROOT_CONTEXT: DirectHostContext = Object.freeze({ depth: 0 });

/**
 * The tree half of React's host config. Instances are created and linked
 * detached; the sink emits native mutations only when a subtree attaches to an
 * emitted parent, so a mount costs one pass over the new subtree.
 */
export function createDirectHostMethods(sink: DirectSink) {
  const place = (
    parent: DirectInstance,
    child: DirectInstance,
    before: DirectInstance | null,
  ): void => sink.attach(parent, child, before);
  const room = new ElementRoom(sink.load);
  const hide = (instance: DirectInstance): void => sink.hide(instance);
  return {
    createInstance(
      type: string,
      props: Props,
      _root: unknown,
      { depth }: DirectHostContext,
      fiber: unknown,
    ): DirectInstance {
      const host = hostElementOf(type, props, sink.preflight, sink.onRewrite);
      const owner = ownerStackOf(fiber);
      if (depth >= MAX_DEPTH) throw tooDeep({ tag: type, owner });
      const instance = sink.create(host.type, host.props, owner, type);
      room.add(instance, fiber);
      return instance;
    },
    createTextInstance(
      text: string,
      _root: unknown,
      { depth }: DirectHostContext,
      fiber: unknown,
    ): DirectInstance {
      if (depth >= MAX_DEPTH) throw tooDeep({ tag: "#text", owner: "" });
      const instance = sink.createText(text);
      room.add(instance, fiber);
      return instance;
    },
    appendInitialChild(parent: DirectInstance, child: DirectInstance): void {
      sink.appendInitial(parent, child);
    },
    /** True asks React for `commitMount`, once the element is part of the screen. */
    finalizeInitialChildren(_instance: DirectInstance, _type: string, props: Props): boolean {
      return props.autoFocus === true;
    },
    commitMount(instance: DirectInstance): void {
      focusAtMount(publicInstanceOf(instance));
    },
    shouldSetTextContent(type: string, props: Props): boolean {
      const host = hostElementOf(type, props, sink.preflight, sink.onRewrite);
      return sink.ownsText(host.type, host.props);
    },
    /** React asks this first in every render from the root. */
    getRootHostContext(container: DirectInstance): DirectHostContext {
      if (container === sink.root) room.start();
      return ROOT_CONTEXT;
    },
    getChildHostContext({ depth }: DirectHostContext): DirectHostContext {
      return HOST_CONTEXTS[depth + 1] ?? HOST_CONTEXTS[MAX_DEPTH] ?? ROOT_CONTEXT;
    },
    getPublicInstance: publicInstanceOf,
    appendChild(parent: DirectInstance, child: DirectInstance): void {
      place(parent, child, null);
    },
    appendChildToContainer(container: DirectInstance, child: DirectInstance): void {
      place(container, child, null);
    },
    insertBefore(parent: DirectInstance, child: DirectInstance, before: DirectInstance): void {
      place(parent, child, before);
    },
    insertInContainerBefore(
      container: DirectInstance,
      child: DirectInstance,
      before: DirectInstance,
    ): void {
      place(container, child, before);
    },
    removeChild(parent: DirectInstance, child: DirectInstance): void {
      sink.remove(parent, child);
    },
    removeChildFromContainer(container: DirectInstance, child: DirectInstance): void {
      sink.remove(container, child);
    },
    clearContainer(container: DirectInstance): void {
      for (const child of container.children.slice()) sink.remove(container, child);
    },
    commitTextUpdate(instance: DirectInstance, _previous: string, next: string): void {
      sink.updateText(instance, next);
    },
    commitUpdate(instance: DirectInstance, type: string, _previous: Props, next: Props): void {
      const nested = instance.type === "view";
      const host = hostElementOf(type, next, sink.preflight, sink.onRewrite, nested);
      if (host.type !== instance.type) {
        throw new ReactHostError(
          `<${type}> cannot change between ${instance.type} and ${host.type} while mounted; give it a different key.`,
        );
      }
      // What was last applied, which for a span that just became a view is not `_previous` lowered.
      sink.update(instance, instance.props, host.props);
    },
    /** Elements take over from the text the instance owned. */
    resetTextContent(instance: DirectInstance): void {
      sink.releaseText(instance);
    },
    hideInstance: hide,
    hideTextInstance: hide,
    unhideInstance(instance: DirectInstance): void {
      sink.unhide(instance);
    },
    unhideTextInstance(instance: DirectInstance, text: string): void {
      sink.updateText(instance, text);
      sink.unhide(instance);
    },
  };
}
