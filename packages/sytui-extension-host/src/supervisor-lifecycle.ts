import type {
  ComponentCloseReceipt,
  ComponentHostResult,
  ComponentRestartReceipt,
  ComponentStartReceipt,
  ComponentSupervisorSnapshot,
  ComponentTaskReceipt,
  ComponentTurnReceipt,
} from "./contracts.ts";
import {
  SUPERVISED_COMPONENT_CANCEL_TASK,
  SUPERVISED_COMPONENT_CLOSE,
  SUPERVISED_COMPONENT_COMPLETE_TASK,
  SUPERVISED_COMPONENT_DISPATCH,
  SUPERVISED_COMPONENT_RESTART,
  SUPERVISED_COMPONENT_START,
  type SupervisedComponent,
} from "./supervised-component.ts";
import { SUPERVISED_COMPONENT_SNAPSHOT } from "./supervisor-base.ts";
import type { ComponentSupervisor } from "./supervisor-state.ts";

const REFLECT_APPLY = Reflect.apply;
const OBJECT_GET_OWN_PROPERTY_DESCRIPTOR = Object.getOwnPropertyDescriptor;
const OBJECT_DEFINE_PROPERTY = Object.defineProperty;
const OBJECT_PREVENT_EXTENSIONS = Object.preventExtensions;
const OBJECT_SET_PROTOTYPE_OF = Object.setPrototypeOf;

type CapturedSupervisedComponentMethod =
  | SupervisedComponent["start"]
  | SupervisedComponent["dispatch"]
  | SupervisedComponent["completeTask"]
  | SupervisedComponent["cancelTask"]
  | SupervisedComponent["restart"]
  | SupervisedComponent["close"];

type SupervisedComponentSnapshotGetter = typeof SUPERVISED_COMPONENT_SNAPSHOT;

function applyCaptured(
  target: SupervisedComponent["start"],
  component: SupervisedComponent,
  argumentsList: readonly [],
): ReturnType<SupervisedComponent["start"]>;
function applyCaptured(
  target: SupervisedComponent["dispatch"],
  component: SupervisedComponent,
  argumentsList: readonly [unknown],
): ReturnType<SupervisedComponent["dispatch"]>;
function applyCaptured(
  target: SupervisedComponent["completeTask"],
  component: SupervisedComponent,
  argumentsList: readonly [unknown],
): ReturnType<SupervisedComponent["completeTask"]>;
function applyCaptured(
  target: SupervisedComponent["cancelTask"],
  component: SupervisedComponent,
  argumentsList: readonly [unknown],
): ReturnType<SupervisedComponent["cancelTask"]>;
function applyCaptured(
  target: SupervisedComponent["restart"],
  component: SupervisedComponent,
  argumentsList: readonly [],
): ReturnType<SupervisedComponent["restart"]>;
function applyCaptured(
  target: SupervisedComponent["close"],
  component: SupervisedComponent,
  argumentsList: readonly [],
): ReturnType<SupervisedComponent["close"]>;
function applyCaptured(
  target: SupervisedComponentSnapshotGetter,
  component: SupervisedComponent,
  argumentsList: readonly [],
): ComponentSupervisorSnapshot;
function applyCaptured(
  target: CapturedSupervisedComponentMethod | typeof SUPERVISED_COMPONENT_SNAPSHOT,
  component: SupervisedComponent,
  argumentsList: readonly unknown[],
): unknown {
  const result: unknown = REFLECT_APPLY(target, component, argumentsList);
  return result;
}

/** Expose lifecycle calls without leaking the mutable supervised component. */
export function createSupervisorFacade(component: SupervisedComponent): ComponentSupervisor {
  const currentPreventExtensions: unknown = OBJECT_GET_OWN_PROPERTY_DESCRIPTOR(
    Object,
    "preventExtensions",
  )?.value;
  if (currentPreventExtensions !== OBJECT_PREVENT_EXTENSIONS) {
    throw new TypeError("Object.preventExtensions changed after host initialization");
  }
  const readSnapshot = (): ComponentSupervisorSnapshot =>
    applyCaptured(SUPERVISED_COMPONENT_SNAPSHOT, component, []);
  const start = (): Promise<ComponentHostResult<ComponentStartReceipt>> =>
    applyCaptured(SUPERVISED_COMPONENT_START, component, []);
  const dispatch = (value: unknown): Promise<ComponentHostResult<ComponentTurnReceipt>> =>
    applyCaptured(SUPERVISED_COMPONENT_DISPATCH, component, [value]);
  const completeTask = (value: unknown): ComponentHostResult<ComponentTaskReceipt> =>
    applyCaptured(SUPERVISED_COMPONENT_COMPLETE_TASK, component, [value]);
  const cancelTask = (value: unknown): ComponentHostResult<ComponentTaskReceipt> =>
    applyCaptured(SUPERVISED_COMPONENT_CANCEL_TASK, component, [value]);
  const restart = (): Promise<ComponentHostResult<ComponentRestartReceipt>> =>
    applyCaptured(SUPERVISED_COMPONENT_RESTART, component, []);
  const close = (): Promise<ComponentHostResult<ComponentCloseReceipt>> =>
    applyCaptured(SUPERVISED_COMPONENT_CLOSE, component, []);
  const facade: ComponentSupervisor = {
    get snapshot(): ComponentSupervisorSnapshot {
      return readSnapshot();
    },
    start,
    dispatch,
    completeTask,
    cancelTask,
    restart,
    close,
  };

  OBJECT_DEFINE_PROPERTY(facade, "snapshot", {
    configurable: false,
    enumerable: true,
    get: readSnapshot,
  });
  OBJECT_DEFINE_PROPERTY(facade, "start", {
    configurable: false,
    enumerable: true,
    writable: false,
    value: start,
  });
  OBJECT_DEFINE_PROPERTY(facade, "dispatch", {
    configurable: false,
    enumerable: true,
    writable: false,
    value: dispatch,
  });
  OBJECT_DEFINE_PROPERTY(facade, "completeTask", {
    configurable: false,
    enumerable: true,
    writable: false,
    value: completeTask,
  });
  OBJECT_DEFINE_PROPERTY(facade, "cancelTask", {
    configurable: false,
    enumerable: true,
    writable: false,
    value: cancelTask,
  });
  OBJECT_DEFINE_PROPERTY(facade, "restart", {
    configurable: false,
    enumerable: true,
    writable: false,
    value: restart,
  });
  OBJECT_DEFINE_PROPERTY(facade, "close", {
    configurable: false,
    enumerable: true,
    writable: false,
    value: close,
  });
  OBJECT_SET_PROTOTYPE_OF(facade, null);
  OBJECT_PREVENT_EXTENSIONS(facade);
  return facade;
}
