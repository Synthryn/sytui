# Other errors

## ACCESSIBILITY

| Code | Cause and fix | Source |
| --- | --- | --- |
| <a id="sytui_accessibility_node_limit"></a>`SYTUI_ACCESSIBILITY_NODE_LIMIT` | A frame has more than 4,096 accessibility nodes; the ones past the limit are not published. Put long lists in a Virtualizer or VirtualFeed. | `packages/sytui/src/direct-interaction-snapshot.ts` |

## ADAPTER

| Code | Message | Cause and fix | Source |
| --- | --- | --- | --- |
| <a id="sytui_adapter_input_invalid"></a>`SYTUI_ADAPTER_INPUT_INVALID` | sytui … is malformed | An adapter call received a malformed or oversized input object. Pass a complete, bounded input of the documented shape. | `packages/sytui/src/adapters-internals.ts` |
| <a id="sytui_adapter_revision_unsupported"></a>`SYTUI_ADAPTER_REVISION_UNSUPPORTED` |  | select an exact supported adapter revision or remove the adapter request | `packages/sytui/src/spec/compatibility.ts` |

## AXIS

| Code | Cause and fix | Source |
| --- | --- | --- |
| <a id="sytui_axis_limit_exceeded"></a>`SYTUI_AXIS_LIMIT_EXCEEDED` | reduce the negotiation offer to the bounded supported axis set | `packages/sytui/src/spec/compatibility.ts` |

## CANVAS

| Code | Message | Cause and fix | Source |
| --- | --- | --- | --- |
| <a id="sytui_canvas_paths_invalid"></a>`SYTUI_CANVAS_PATHS_INVALID` | Invalid bounded canvas payload; only its cell summary is available | The canvas path payload is malformed or too large, so only a cell summary is drawn. Supply a bounded, well-formed path list. | `crates/sytui-engine-tree/src/rich_media_diagnostics.rs` |

## CAPABILITY

| Code | Cause and fix | Source |
| --- | --- | --- |
| <a id="sytui_capability_invalid_evidence"></a>`SYTUI_CAPABILITY_INVALID_EVIDENCE` | Capability evidence given to the ledger is malformed. Pass evidence from the probe or host API unchanged. | `packages/sytui/src/host/capability.ts` |
| <a id="sytui_capability_limit_exceeded"></a>`SYTUI_CAPABILITY_LIMIT_EXCEEDED` | The capability ledger holds more entries than its limit. Reuse one ledger per terminal and drop stale evidence. | `packages/sytui/src/host/capability.ts` |

## CONDITION

| Code | Cause and fix | Source |
| --- | --- | --- |
| <a id="sytui_condition_budget_exceeded"></a>`SYTUI_CONDITION_BUDGET_EXCEEDED` | A style condition (media, container or supports query) took too long to evaluate. Simplify the condition to fit the evaluation budget. | `crates/sytui-engine-style-runtime/src/style_programs/eval.rs` |
| <a id="sytui_condition_container_loop"></a>`SYTUI_CONDITION_CONTAINER_LOOP` | A container size depends on its own query results. Avoid container sizes that depend on their own query results. | `crates/sytui-engine-style-runtime/src/style_programs/eval.rs` |
| <a id="sytui_condition_invalid_media_value"></a>`SYTUI_CONDITION_INVALID_MEDIA_VALUE` | A boolean media feature was compared with a value other than 0 or 1. Compare boolean media features with 0 or 1. | `crates/sytui-engine-style-runtime/src/style_programs/eval.rs` |
| <a id="sytui_condition_supports_undecided"></a>`SYTUI_CONDITION_SUPPORTS_UNDECIDED` | A `supports-*` query has no published verdict. Publish a verdict for the query or remove it. | `crates/sytui-engine-style-runtime/src/style_programs/eval.rs` |
| <a id="sytui_condition_unsupported"></a>`SYTUI_CONDITION_UNSUPPORTED` | The variant needs a condition the terminal host does not implement. Remove the variant. | `crates/sytui-engine-style-runtime/src/style_programs/eval.rs` |

## CONFIG

| Code | Message | Cause and fix | Source |
| --- | --- | --- | --- |
| <a id="sytui_config_invalid"></a>`SYTUI_CONFIG_INVALID` | …: expected a default export (export default defineConfig({ ... })) | default-export the object returned by defineConfig() | `packages/sytui/src/config/load.ts` |
| <a id="sytui_config_load_failed"></a>`SYTUI_CONFIG_LOAD_FAILED` | … could not be loaded${cause instanceof Error ?  | fix the error in the config file or remove it | `packages/sytui/src/config/load.ts` |
| <a id="sytui_config_typescript_unsupported"></a>`SYTUI_CONFIG_TYPESCRIPT_UNSUPPORTED` | … could not be loaded: it uses TypeScript that Node cannot strip (enum, namespace, parameter properties)${cause instanceof Error ?  | use erasable TypeScript syntax only in the config file, or run under tsx or bun | `packages/sytui/src/config/load.ts` |

## CONTRACT

| Code | Cause and fix | Source |
| --- | --- | --- |
| <a id="sytui_contract_revision_unsupported"></a>`SYTUI_CONTRACT_REVISION_UNSUPPORTED` | A style bundle or extension was built for a contract revision this build does not support. Rebuild the bundle with the matching SyTUI version. | `packages/sytui/src/core/style-registry-normalize.ts` |

## CROSS

| Code | Cause and fix | Source |
| --- | --- | --- |
| <a id="sytui_cross_reference_invalid"></a>`SYTUI_CROSS_REFERENCE_INVALID` | A value refers to a node or item that does not exist, or refers to one twice. Make every reference point to one existing item. | `packages/sytui/src/core/accessibility.ts` |

## CSS

| Code | Cause and fix | Source |
| --- | --- | --- |
| <a id="sytui_css_invalid_value"></a>`SYTUI_CSS_INVALID_VALUE` | A CSS value is malformed for its property. Correct the value; see the Tailwind support page. | `crates/sytui-engine-css/src/style_css/value.rs` |
| <a id="sytui_css_limit_exceeded"></a>`SYTUI_CSS_LIMIT_EXCEEDED` | CSS input is larger or more nested than the engine allows. Split or shrink the stylesheet. | `crates/sytui-engine-css/src/style_css/value.rs` |
| <a id="sytui_css_unresolved_variable"></a>`SYTUI_CSS_UNRESOLVED_VARIABLE` | A `var(--name)` has no definition and no fallback. Define the variable on an ancestor or add a fallback. | `crates/sytui-engine-css/src/style_css/value.rs` |
| <a id="sytui_css_unsupported_property"></a>`SYTUI_CSS_UNSUPPORTED_PROPERTY` | The CSS property has no terminal equivalent. Remove it; see the Limitations page. | `crates/sytui-engine-css/src/style_css/value.rs` |
| <a id="sytui_css_unsupported_value"></a>`SYTUI_CSS_UNSUPPORTED_VALUE` | The property is supported but this value is not. Use a supported value; see the Tailwind support page. | `crates/sytui-engine-css/src/style_css/value.rs` |
| <a id="sytui_css_variable_cycle"></a>`SYTUI_CSS_VARIABLE_CYCLE` | CSS custom properties refer to each other in a loop. Break the cycle between the variables. | `crates/sytui-engine-css/src/style_css/value.rs` |

## FEATURE

| Code | Cause and fix | Source |
| --- | --- | --- |
| <a id="sytui_feature_revision_unsupported"></a>`SYTUI_FEATURE_REVISION_UNSUPPORTED` | request the exact supported feature revision | `packages/sytui/src/spec/compatibility.ts` |

## GRAPH

| Code | Cause and fix | Source |
| --- | --- | --- |
| <a id="sytui_graph_cycle"></a>`SYTUI_GRAPH_CYCLE` | A dependency graph (extensions, themes or bundles) contains a cycle. Remove the circular dependency. | `packages/sytui/src/spec/validation-shared.ts` |

## HASH

| Code | Cause and fix | Source |
| --- | --- | --- |
| <a id="sytui_hash_mismatch"></a>`SYTUI_HASH_MISMATCH` | load the manifest and corpus published for the requested contract revision | `packages/sytui/src/spec/compatibility.ts` |

## ICON

| Code | Message | Cause and fix | Source |
| --- | --- | --- | --- |
| <a id="sytui_icon_unknown"></a>`SYTUI_ICON_UNKNOWN` | Unknown icon name; only its cell label is available | The icon name does not exist, so only its text label is drawn. Use a name from the icon set. | `crates/sytui-engine-tree/src/rich_media_diagnostics.rs` |

## ID

| Code | Cause and fix | Source |
| --- | --- | --- |
| <a id="sytui_id_out_of_range"></a>`SYTUI_ID_OUT_OF_RANGE` | A node or resource id is outside the allowed range. Use ids within the documented range. | `packages/sytui/src/spec/validation-schema.ts` |

## IMAGE

| Code | Message | Cause and fix | Source |
| --- | --- | --- | --- |
| <a id="sytui_image_decode_failed"></a>`SYTUI_IMAGE_DECODE_FAILED` | Image decoding failed; supply a bounded PNG or JPEG | The image bytes could not be decoded. Supply a bounded PNG or JPEG. | `crates/sytui-engine-tree/src/rich_media_diagnostics.rs` |

## KEYMAP

| Code | Cause and fix | Source |
| --- | --- | --- |
| <a id="sytui_keymap_canonicalize_failed"></a>`SYTUI_KEYMAP_CANONICALIZE_FAILED` | A key sequence could not be normalized. Pass an array of valid key strokes. | `packages/sytui/src/keymap.ts` |
| <a id="sytui_keymap_compile_failed"></a>`SYTUI_KEYMAP_COMPILE_FAILED` | The application keymap could not be compiled. Read the cause; fix conflicting or invalid bindings. | `packages/sytui/src/keymap.ts` |
| <a id="sytui_keymap_format_failed"></a>`SYTUI_KEYMAP_FORMAT_FAILED` | A key sequence could not be formatted for display. Pass normalized key strokes. | `packages/sytui/src/keymap.ts` |

## MANIFEST

| Code | Cause and fix | Source |
| --- | --- | --- |
| <a id="sytui_manifest_malformed"></a>`SYTUI_MANIFEST_MALFORMED` | A manifest file is malformed. Validate it against the schema and fix the reported field. | `packages/sytui/src/spec/manifest.ts` |

## MODE

| Code | Message | Cause and fix | Source |
| --- | --- | --- | --- |
| <a id="sytui_mode_closed"></a>`SYTUI_MODE_CLOSED` |  | A terminal mode was requested after the mode manager closed. Acquire modes from a live terminal route. | `packages/sytui/src/host/mode-lease-validation.ts` |
| <a id="sytui_mode_controller_failure"></a>`SYTUI_MODE_CONTROLLER_FAILURE` | … controller returned a promise | The mode controller failed, returned an unknown state, or was asynchronous where a synchronous call was needed. Read the message; return a known mode state, use `acquire()` for asynchronous controllers, or start a fresh terminal route. | `packages/sytui/src/host/mode-lease-lifecycle.ts` |
| <a id="sytui_mode_invalid_surface"></a>`SYTUI_MODE_INVALID_SURFACE` | invalid surface ID | A mode lease had an empty or too long surface id, or asked for the alternate screen from a surface that is not fullscreen. Use a surface id of 1 to 128 characters; use a fullscreen surface for the alternate screen. | `packages/sytui/src/host/mode-lease-validation.ts` |
| <a id="sytui_mode_limit_exceeded"></a>`SYTUI_MODE_LIMIT_EXCEEDED` | surface-entry capacity | Too many mode leases are held at once. Release an existing mode lease before acquiring another. | `packages/sytui/src/host/mode-lease-acquisition.ts` |

## NAPI

| Code | Cause and fix | Source |
| --- | --- | --- |
| <a id="sytui_napi_internal"></a>`SYTUI_NAPI_INTERNAL` | The native addon hit an internal error. Report it with the message; rebuild the addon. | `crates/sytui-native-session/src/error.rs` |
| <a id="sytui_napi_invalid_input"></a>`SYTUI_NAPI_INVALID_INPUT` | The native addon rejected an argument as malformed. Read the message for the field and correct it. | `crates/sytui-native-session/src/error.rs` |
| <a id="sytui_napi_invalid_state"></a>`SYTUI_NAPI_INVALID_STATE` | A native addon call was made in a state that does not allow it. Check call order, such as use after close. | `crates/sytui-native-session/src/error.rs` |
| <a id="sytui_napi_node_limit_exceeded"></a>`SYTUI_NAPI_NODE_LIMIT_EXCEEDED` | The tree has more nodes than the native engine allows. Virtualize long lists or reduce the number of rendered nodes. | `crates/sytui-native-session/src/error.rs` |
| <a id="sytui_napi_stale_generation"></a>`SYTUI_NAPI_STALE_GENERATION` | A native call used a handle from an earlier tree generation. Use handles from the latest commit. | `crates/sytui-native-session/src/error.rs` |
| <a id="sytui_napi_unsupported"></a>`SYTUI_NAPI_UNSUPPORTED` | The native addon does not support the requested operation. Update the addon, or avoid the feature on this platform. | `crates/sytui-native-session/src/error.rs` |

## NEGOTIATION

| Code | Cause and fix | Source |
| --- | --- | --- |
| <a id="sytui_negotiation_malformed"></a>`SYTUI_NEGOTIATION_MALFORMED` | provide a closed bounded compatibility support and request envelope | `packages/sytui/src/spec/compatibility.ts` |

## PACKAGE

| Code | Cause and fix | Source |
| --- | --- | --- |
| <a id="sytui_package_version_unsupported"></a>`SYTUI_PACKAGE_VERSION_UNSUPPORTED` | use the exact supported package build and negotiate its contract revision separately | `packages/sytui/src/spec/compatibility.ts` |

## PLATFORM

| Code | Message | Cause and fix | Source |
| --- | --- | --- | --- |
| <a id="sytui_platform_build_unsupported"></a>`SYTUI_PLATFORM_BUILD_UNSUPPORTED` | unsupported declared platform build | This build of the platform adapter is not supported. Use a supported SyTUI build. | `packages/sytui/src/host/platform-adapter.ts` |
| <a id="sytui_platform_configuration_invalid"></a>`SYTUI_PLATFORM_CONFIGURATION_INVALID` | invalid platform route configuration | The platform adapter configuration is invalid. Correct the option named in the message. | `packages/sytui/src/host/platform-adapter.ts` |
| <a id="sytui_platform_route_mismatch"></a>`SYTUI_PLATFORM_ROUTE_MISMATCH` | platform route evidence mismatch | The adapter was called with a route that is not its own. Use the route from the same adapter. | `packages/sytui/src/host/platform-adapter.ts` |
| <a id="sytui_platform_version_unsupported"></a>`SYTUI_PLATFORM_VERSION_UNSUPPORTED` | unsupported platform adapter version | The platform version is older or newer than this build supports. Update SyTUI or the platform. | `packages/sytui/src/host/platform-adapter.ts` |

## PROFILE

| Code | Cause and fix | Source |
| --- | --- | --- |
| <a id="sytui_profile_unsupported"></a>`SYTUI_PROFILE_UNSUPPORTED` | select a profile with published vectors for this host | `packages/sytui/src/spec/compatibility.ts` |

## REACT

| Code | Cause and fix | Source |
| --- | --- | --- |
| <a id="sytui_react_incompatible_version"></a>`SYTUI_REACT_INCOMPATIBLE_VERSION` | The installed React is older than 19.3.0 or not 19, or react-reconciler is not 0.34.0. Install the version the message asks for, remove incompatible overrides, and reinstall @synthryn/sytui. | `packages/sytui/src/react/compatibility.ts` |

## REENTRANT

| Code | Message | Cause and fix | Source |
| --- | --- | --- | --- |
| <a id="sytui_reentrant_queue_wait"></a>`SYTUI_REENTRANT_QUEUE_WAIT` | Cannot … from a callback that owns the awaited queue; return from the callback before awaiting that work | A callback awaited the queue that is running it, which would deadlock. Return from the callback before awaiting that work. | `packages/sytui/src/host/interaction-handlers.ts` |

## REQUIRED

| Code | Cause and fix | Source |
| --- | --- | --- |
| <a id="sytui_required_feature_unavailable"></a>`SYTUI_REQUIRED_FEATURE_UNAVAILABLE` | The value needs a terminal feature that this session does not have. Provide a fallback, or run in a terminal that supports the feature. | `packages/sytui/src/core/style-validation-primitives.ts` |

## REVISION

| Code | Cause and fix | Source |
| --- | --- | --- |
| <a id="sytui_revision_malformed"></a>`SYTUI_REVISION_MALFORMED` | A revision field is not a valid revision number. Use the revision values the package publishes. | `packages/sytui/src/spec/revision.ts` |

## SCHEMA

| Code | Cause and fix | Source |
| --- | --- | --- |
| <a id="sytui_schema_validation_failed"></a>`SYTUI_SCHEMA_VALIDATION_FAILED` | A value did not match its contract schema. Correct the field named in the error and send the value again. | `packages/sytui/src/core/accessibility.ts` |

## STALE

| Code | Cause and fix | Source |
| --- | --- | --- |
| <a id="sytui_stale_generation"></a>`SYTUI_STALE_GENERATION` | discard stale work and negotiate again with the current generation | `packages/sytui/src/spec/compatibility.ts` |

## THEME

| Code | Message | Cause and fix | Source |
| --- | --- | --- | --- |
| <a id="sytui_theme_invalid"></a>`SYTUI_THEME_INVALID` | tailwind.theme is not valid CSS: … at line …, column … | fix the CSS passed as tailwind.theme | `packages/sytui/src/direct-app-assembly.ts` |
| <a id="sytui_theme_unresolved"></a>`SYTUI_THEME_UNRESOLVED` |  | A theme value cannot be used: it is malformed, or names a mode or token the theme does not have. Correct the value the message names, or add the mode or token to the theme. | `crates/sytui-engine-style/src/style_theme/model.rs` |

## TRANSACTION

| Code | Message | Cause and fix | Source |
| --- | --- | --- | --- |
| <a id="sytui_transaction_cancelled"></a>`SYTUI_TRANSACTION_CANCELLED` | sytui transaction action was cancelled | The transaction action was cancelled. Restore application state before retrying. | `packages/sytui/src/adapters-transaction.ts` |
| <a id="sytui_transaction_failed"></a>`SYTUI_TRANSACTION_FAILED` |  | The transaction action threw. Read the cause, repair the action and retry. | `packages/sytui/src/adapters-transaction.ts` |
| <a id="sytui_transaction_input_invalid"></a>`SYTUI_TRANSACTION_INPUT_INVALID` | sytui transaction options are unreadable | The transaction options are missing or unreadable. Pass bounded options and callbacks. | `packages/sytui/src/adapters-transaction.ts` |
| <a id="sytui_transaction_rollback_failed"></a>`SYTUI_TRANSACTION_ROLLBACK_FAILED` | sytui transaction rollback failed | Rolling back a failed transaction also failed. Restore application state by hand before retrying. | `packages/sytui/src/adapters-transaction.ts` |

## UNKNOWN

| Code | Cause and fix | Source |
| --- | --- | --- |
| <a id="sytui_unknown_critical_feature"></a>`SYTUI_UNKNOWN_CRITICAL_FEATURE` | remove the unknown critical feature or use a manifest that defines it | `packages/sytui/src/spec/compatibility.ts` |
| <a id="sytui_unknown_error"></a>`SYTUI_UNKNOWN_ERROR` | A value that is not an Error was thrown. Throw Error objects; read the cause field. | `packages/sytui/src/errors.ts` |
