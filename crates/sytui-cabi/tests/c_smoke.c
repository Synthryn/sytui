#include "../include/sytui_cabi.h"
#include <string.h>

static void put_u32(uint8_t *bytes, uint32_t value) {
    bytes[0] = (uint8_t)value;
    bytes[1] = (uint8_t)(value >> 8);
    bytes[2] = (uint8_t)(value >> 16);
    bytes[3] = (uint8_t)(value >> 24);
}

static void put_u64(uint8_t *bytes, uint64_t value) {
    for (uint32_t index = 0; index < 8; ++index) {
        bytes[index] = (uint8_t)(value >> (index * 8));
    }
}

static void put_handle(uint8_t *bytes, uint64_t session_id, uint64_t node_id) {
    put_u64(bytes, session_id);
    put_u64(bytes + 8, node_id);
    put_u64(bytes + 16, 1);
}

int main(void) {
    SytuiError error;
    SytuiVersion version;
    SytuiRuntime *runtime = 0;
    SytuiSession *session = 0;
    SytuiCommitReceipt receipt;
    SytuiEventDrain events;
    SytuiOutput output;
    uint64_t session_id;
    uint8_t batch[256] = {};
    uint8_t frame[135] = {};
    uint32_t length = 0;
    SytuiEventDrain invalid_events = {0};
    SytuiOutput invalid_output = {0};
    SytuiSnapshot invalid_snapshot = {0};

    invalid_events.len = 1;
    if (sytui_event_drain_release(&invalid_events, &error) != SYTUI_STATUS_INVALID_ARGUMENT) return 22;
    if (invalid_events.events != NULL || invalid_events.len != 1) return 23;
    invalid_events.len = 0;
    if (sytui_event_drain_release(&invalid_events, &error) != SYTUI_STATUS_OK) return 24;

    invalid_output.len = 1;
    if (sytui_output_release(&invalid_output, &error) != SYTUI_STATUS_INVALID_ARGUMENT) return 25;
    if (invalid_output.bytes != NULL || invalid_output.len != 1) return 26;
    invalid_output.len = 0;
    if (sytui_output_release(&invalid_output, &error) != SYTUI_STATUS_OK) return 27;

    invalid_snapshot.len = 1;
    if (sytui_snapshot_release(&invalid_snapshot, &error) != SYTUI_STATUS_INVALID_ARGUMENT) return 28;
    if (invalid_snapshot.bytes != NULL || invalid_snapshot.len != 1) return 29;
    invalid_snapshot.len = 0;
    if (sytui_snapshot_release(&invalid_snapshot, &error) != SYTUI_STATUS_OK) return 30;

    if (sytui_abi_version(&version, &error) != SYTUI_STATUS_OK) return 1;
    if (version.major != SYTUI_C_ABI_MAJOR) return 2;
    if (sytui_runtime_create(version, &runtime, &error) != SYTUI_STATUS_OK) return 3;
    if (sytui_runtime_open_session(runtime, &session, &error) != SYTUI_STATUS_OK) return 4;
    if (sytui_session_id(session, &session_id, &error) != SYTUI_STATUS_OK) return 5;
    if (session_id == 0) return 6;

    memcpy(batch, "SYTM", 4);
    batch[4] = 0;
    batch[5] = 0;
    batch[6] = 4;
    batch[7] = 0;
    batch[8] = 4;
    batch[9] = 0;
    batch[10] = 1;
    put_handle(batch + 11, session_id, 1);
    batch[35] = 3;
    put_handle(batch + 36, session_id, 2);
    put_handle(batch + 60, session_id, 1);
    put_u32(batch + 84, 5);
    memcpy(batch + 88, "ready", 5);
    batch[93] = 5;
    put_handle(batch + 94, session_id, 1);
    put_handle(batch + 118, session_id, 2);
    batch[142] = 7;
    put_u64(batch + 143, 1);
    length = 151;

    if (sytui_session_submit(session, batch, length, &receipt, &error) != SYTUI_STATUS_OK) return 7;
    if (receipt.accepted != 1 || receipt.transaction != 1) return 8;
    if (sytui_session_drain_events(session, 8, &events, &error) != SYTUI_STATUS_OK) return 9;
    if (events.len != 1 || events.events[0].transaction != 1) return 10;
    if (sytui_event_drain_release(&events, &error) != SYTUI_STATUS_OK) return 11;
    if (sytui_session_drain_output(session, UINT64_MAX, &output, &error) != SYTUI_STATUS_OK) return 12;
    if (output.len == 0 || output.transaction != 1) return 13;
    if (sytui_output_release(&output, &error) != SYTUI_STATUS_OK) return 14;

    memcpy(frame, "SYTC", 4);
    frame[6] = 2;
    put_u64(frame + 8, 2);
    frame[24] = 1;
    frame[26] = 1;
    memcpy(frame + 36, SYTUI_CELL_FRAME_DEFAULT_UNICODE_PROFILE_HASH, SYTUI_CELL_FRAME_PROFILE_HASH_BYTES);
    frame[100] = 1;
    frame[105] = 1;
    frame[130] = 1;
    frame[134] = ' ';
    if (sytui_session_submit_cell_frame(session, frame, sizeof(frame), &receipt, &error) != SYTUI_STATUS_OK) return 15;
    if (receipt.accepted != 1 || receipt.transaction != 2) return 16;
    if (sytui_session_drain_cell_frame(session, &output, &error) != SYTUI_STATUS_OK) return 17;
    if (output.len != sizeof(frame) || output.transaction != 2) return 18;
    if (sytui_output_release(&output, &error) != SYTUI_STATUS_OK) return 19;
    if (sytui_session_release(&session, &error) != SYTUI_STATUS_OK) return 20;
    if (sytui_runtime_release(&runtime, &error) != SYTUI_STATUS_OK) return 21;
    return 0;
}
