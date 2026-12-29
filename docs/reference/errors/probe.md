# PROBE errors

| Code | Message | Cause and fix | Source |
| --- | --- | --- | --- |
| <a id="sytui_probe_closed"></a>`SYTUI_PROBE_CLOSED` |  | A terminal probe was used after it closed. Start a new probe. | `packages/sytui/src/host/probe-state.ts` |
| <a id="sytui_probe_invalid_definition"></a>`SYTUI_PROBE_INVALID_DEFINITION` |  | A probe definition is malformed. Fix the definition fields named in the message. | `packages/sytui/src/host/probe-contracts.ts` |
| <a id="sytui_probe_invalid_timestamp"></a>`SYTUI_PROBE_INVALID_TIMESTAMP` |  | A probe was given a timestamp that is not monotonic or not finite. Use a monotonic clock in milliseconds. | `packages/sytui/src/host/probe-state.ts` |
| <a id="sytui_probe_lease_failure"></a>`SYTUI_PROBE_LEASE_FAILURE` | parser lease acquisition failed | The probe could not get exclusive use of the input parser. Restore the parser lease before starting another probe. | `packages/sytui/src/host/probe-broker.ts` |
| <a id="sytui_probe_lifecycle_timeout"></a>`SYTUI_PROBE_LIFECYCLE_TIMEOUT` |  | The terminal did not reply to a probe in time. Treat the capability as unknown; check that the terminal answers queries. | `packages/sytui/src/host/probe-contracts.ts` |
| <a id="sytui_probe_query_failure"></a>`SYTUI_PROBE_QUERY_FAILURE` | probe query submission failed | Sending the probe query failed. Restore the query sink and keep controls inside the encoder. | `packages/sytui/src/host/probe-broker.ts` |
| <a id="sytui_probe_resolver_failure"></a>`SYTUI_PROBE_RESOLVER_FAILURE` | probe reply resolver failed | The probe reply resolver threw. Fix the resolver; retry in a fresh capability epoch. | `packages/sytui/src/host/probe-broker.ts` |
