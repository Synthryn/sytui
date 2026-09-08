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

The `sytui` facade can bridge notifications with `createControllerSource`; it
does not create a second controller lifecycle.

## Canonical documents

- [`@sytui/controllers` README](https://github.com/Synthryn/sytui/blob/dev/packages/sytui-controllers/README.md)
  covers controller families, process sessions, clipboard policy, and the
  packed-consumer check.
- [Public API: controllers, actions, and tests](https://github.com/Synthryn/sytui/blob/dev/packages/sytui/docs/api.md#controllers-actions-and-tests)
  shows the facade bridge and catalogue usage.
- [Product guide: controlled forms](https://github.com/Synthryn/sytui/blob/dev/packages/sytui/docs/product-guide.md#controlled-forms)
  and [editor and document editing](https://github.com/Synthryn/sytui/blob/dev/packages/sytui/docs/product-guide.md#editor-and-document-editing)
  provide application recipes.

Do not import implementation files under a package's `src/` directory. The
root export is the only documented package boundary.
