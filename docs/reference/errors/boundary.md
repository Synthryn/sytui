# BOUNDARY errors

| Code | Cause and fix | Source |
| --- | --- | --- |
| <a id="sytui_boundary_cycle"></a>`SYTUI_BOUNDARY_CYCLE` | A value given as JSON contains an object that refers back to itself. Remove the object cycle; refer to other items by id. | `packages/sytui/src/core/style-validation-primitives.ts` |
| <a id="sytui_boundary_duplicate_key"></a>`SYTUI_BOUNDARY_DUPLICATE_KEY` | A JSON document at a trust boundary repeats an object key. Remove the duplicate key. | `packages/sytui/src/spec/json.ts` |
| <a id="sytui_boundary_invalid_unicode"></a>`SYTUI_BOUNDARY_INVALID_UNICODE` | A string passed to a custom surface contains invalid UTF-16 (a lone surrogate). Pass well-formed Unicode strings. | `packages/sytui/src/spec/json.ts` |
| <a id="sytui_boundary_limit_exceeded"></a>`SYTUI_BOUNDARY_LIMIT_EXCEEDED` | A value passed to a custom surface is larger or deeper than the allowed bound. Shrink the payload to within the documented limits. | `packages/sytui/src/core/custom-surface-errors.ts` |
| <a id="sytui_boundary_malformed_json"></a>`SYTUI_BOUNDARY_MALFORMED_JSON` | A document at a trust boundary is not valid JSON. Fix the JSON syntax. | `packages/sytui/src/spec/json.ts` |
| <a id="sytui_boundary_malformed_value"></a>`SYTUI_BOUNDARY_MALFORMED_VALUE` | A value crossing the public boundary has the wrong shape. Pass a plain value of the documented type. | `packages/sytui/src/core/cell-surface.ts` |
| <a id="sytui_boundary_unsafe_number"></a>`SYTUI_BOUNDARY_UNSAFE_NUMBER` | A number is not finite or not a safe integer where one is required. Pass finite numbers; use safe integers for ids and counts. | `packages/sytui/src/core/custom-surface-errors.ts` |
