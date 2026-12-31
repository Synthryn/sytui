import type { DirectInstance } from "./contract.ts";
import { hostElementOf } from "./html.ts";
import { ReactHostError } from "../host-props.ts";
import { ownerStackOf } from "./owner-stack.ts";
import { publicInstanceOf } from "./public-instance.ts";
import type { DirectSink } from "./sink.ts";

type Props = Readonly<Record<string, unknown>>;
export type DirectHostContext = Readonly<{ renderer: "sytui" }>;

const HOST_CONTEXT: DirectHostContext = Object.freeze({ renderer: "sytui" });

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
  const hide = (instance: DirectInstance): void => sink.hide(instance);
  return {
    createInstance(
      type: string,
      props: Props,
      _root: unknown,
      _context: unknown,
      fiber: unknown,
    ): DirectInstance {
      const host = hostElementOf(
        type,
        props,
        sink.preflight,
        sink.onRewrite,
        false,
        sink.openLinks,
      );
      return sink.create(host.type, host.props, ownerStackOf(fiber), type);
    },
    createTextInstance(text: string): DirectInstance {
      return sink.createText(text);
    },
    appendInitialChild(parent: DirectInstance, child: DirectInstance): void {
      sink.appendInitial(parent, child);
    },
    /** True asks React for `commitMount`, once the element is part of the screen. */
    finalizeInitialChildren(_instance: DirectInstance, _type: string, props: Props): boolean {
      return props.autoFocus === true;
    },
    commitMount(instance: DirectInstance): void {
      publicInstanceOf(instance).focus();
    },
    shouldSetTextContent(type: string, props: Props): boolean {
      const host = hostElementOf(
        type,
        props,
        sink.preflight,
        sink.onRewrite,
        false,
        sink.openLinks,
      );
      return sink.ownsText(host.type, host.props);
    },
    getRootHostContext(): DirectHostContext {
      return HOST_CONTEXT;
    },
    getChildHostContext(parent: DirectHostContext | undefined): DirectHostContext {
      return parent ?? HOST_CONTEXT;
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
      const host = hostElementOf(
        type,
        next,
        sink.preflight,
        sink.onRewrite,
        nested,
        sink.openLinks,
      );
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
