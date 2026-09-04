#include "../include/sytui_cabi.h"

int main(void) {
    SytuiError error = {};
    SytuiVersion version = {};
    SytuiRuntime *runtime = 0;
    SytuiSession *session = 0;
    SytuiCommitReceipt receipt = {};
    SytuiEventDrain events = {};
    SytuiOutput output = {};

    if (sytui_abi_version(&version, &error) != SYTUI_STATUS_OK) return 1;
    if (version.major != SYTUI_C_ABI_MAJOR) return 2;
    if (sytui_runtime_create(&runtime, &error) != SYTUI_STATUS_OK) return 3;
    if (sytui_runtime_open_session(runtime, &session, &error) != SYTUI_STATUS_OK) return 4;
    if (sytui_session_submit(session, 0, 1, &receipt, &error) !=
        SYTUI_STATUS_INVALID_BUFFER) return 5;
    if (sytui_session_drain_events(session, 0, &events, &error) != SYTUI_STATUS_OK) return 6;
    if (sytui_event_drain_release(&events, &error) != SYTUI_STATUS_OK) return 7;
    if (sytui_session_drain_output(session, 0, &output, &error) != SYTUI_STATUS_OK) return 8;
    if (sytui_output_release(&output, &error) != SYTUI_STATUS_OK) return 9;
    if (sytui_session_release(&session, &error) != SYTUI_STATUS_OK) return 10;
    if (sytui_runtime_release(&runtime, &error) != SYTUI_STATUS_OK) return 11;
    return 0;
}
