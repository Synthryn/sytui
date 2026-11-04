# Controllers

`@sytui/controllers` contains headless, framework-neutral state machines. Use
the package root when an application needs retained interaction state or an
advanced integration needs a controller without owning a terminal.

## Quick scan

| Area                      | Examples                                                                                       | Boundary                                                             |
| ------------------------- | ---------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| Selection and navigation  | `SelectionController`, `TabsController`, `ListController`, `MenuController`, `TableController` | Immutable snapshots and semantic command IDs                         |
| Forms and documents       | `TextInputController`, `DocumentEditorController`, `DocumentSource`                            | Caller owns the controller lifetime and persistence                  |
| Overlays and prompts      | `DialogController`, question and approval queues                                               | Headless state; `sytui/ui` supplies the view                         |
| Streaming and transcripts | Agent stream, transcript, and structured-tool state                                            | Bounded retained snapshots                                           |
| Processes                 | `ProcessSession`                                                                               | Injected process boundary; no shell or command selection             |
| Clipboard                 | `ClipboardCapability` and clipboard helpers                                                    | Injected host adapter; explicit policy, gesture, deadline, and route |
| Large lists               | `VirtualizationController`                                                                     | Bounded materialized windows, not a database or cache                |

The package is **Supported (incubation)** for controlled private consumers. It
is headless: controllers do not read terminal handles or render cells.

## Integration path

1. Create a controller in application-owned state.
2. Pass it to the matching `sytui/ui` component when the component supports a
   controller prop.
3. Route keyboard, pointer, and programmatic input through one semantic action
   binding.
4. Subscribe to snapshots and dispose the controller with its owning workflow.

In React, read a controller with `useSyncExternalStore((listener) =>
controller.subscribe(listener), () => controller.snapshot)`; the facade does not create a second controller lifecycle.

## Canonical documents

- [Forms and editor](../guides/forms-editor.md) provides application recipes
  for text and document controllers.
- [`sytui/ui` catalogue](ui.md) lists the controller-aware component props and
  stable parts.
- [Testing](testing.md) shows deterministic controller and interaction checks.

Do not import implementation files under a package's `src/` directory. The
root export is the only documented package boundary.
