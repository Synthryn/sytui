package sytui

/*
#include "sytui_cabi.h"
*/
import "C"

import "unsafe"

// DrainEvents copies at most maximum completed commit events. With no limit it
// drains the largest value accepted by the C ABI.
func (s *Session) DrainEvents(maximum ...uint32) ([]CommitEvent, error) {
	max, err := optionalUint32Limit(maximum)
	if err != nil {
		return nil, err
	}
	if s == nil {
		return nil, &Error{Code: StatusInvalidHandle}
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	ptr, err := s.active()
	if err != nil {
		return nil, err
	}
	var drain C.SytuiEventDrain
	var value C.SytuiError
	status := C.sytui_session_drain_events(ptr, C.uint32_t(max), &drain, &value)
	if err := statusError(status, value); err != nil {
		return nil, err
	}
	events, copyErr := copyCommitEvents(drain)
	releaseErr := releaseEventDrain(&drain)
	if copyErr != nil {
		return nil, copyErr
	}
	if releaseErr != nil {
		return nil, releaseErr
	}
	return events, nil
}

func copyCommitEvents(drain C.SytuiEventDrain) ([]CommitEvent, error) {
	if drain.len == 0 {
		if drain.events != nil {
			return nil, &Error{Code: StatusInternalError}
		}
		return []CommitEvent{}, nil
	}
	if drain.events == nil {
		return nil, &Error{Code: StatusInternalError}
	}
	if uint64(drain.len) > uint64(maxInt()) {
		return nil, &Error{Code: StatusInternalError}
	}
	values := unsafe.Slice((*C.SytuiEvent)(unsafe.Pointer(drain.events)), int(drain.len))
	events := make([]CommitEvent, len(values))
	for index, value := range values {
		events[index] = CommitEvent{
			Transaction: uint64(value.transaction),
			NodeCount:   uint64(value.node_count),
			Revision:    uint64(value.revision),
			Columns:     uint16(value.columns),
			Rows:        uint16(value.rows),
			Noop:        value.noop != 0,
			OutputBytes: uint64(value.output_bytes),
		}
	}
	return events, nil
}

func releaseEventDrain(drain *C.SytuiEventDrain) error {
	var value C.SytuiError
	status := C.sytui_event_drain_release(drain, &value)
	return statusError(status, value)
}

// DrainOutput copies at most maximum output bytes and preserves transaction
// provenance. With no limit it uses the largest uint64 accepted by the C ABI.
func (s *Session) DrainOutput(maximum ...uint64) (Output, error) {
	max, err := optionalUint64Limit(maximum)
	if err != nil {
		return Output{}, err
	}
	if s == nil {
		return Output{}, &Error{Code: StatusInvalidHandle}
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	ptr, err := s.active()
	if err != nil {
		return Output{}, err
	}
	var output C.SytuiOutput
	var value C.SytuiError
	status := C.sytui_session_drain_output(ptr, C.uint64_t(max), &output, &value)
	if err := statusError(status, value); err != nil {
		return Output{}, err
	}
	result, copyErr := copyOutput(output)
	releaseErr := releaseOutput(&output)
	if copyErr != nil {
		return Output{}, copyErr
	}
	if releaseErr != nil {
		return Output{}, releaseErr
	}
	return result, nil
}

// DrainCellFrame copies the latest retained external cell frame and releases
// its Rust-owned storage before returning.
func (s *Session) DrainCellFrame() (Output, error) {
	if s == nil {
		return Output{}, &Error{Code: StatusInvalidHandle}
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	ptr, err := s.active()
	if err != nil {
		return Output{}, err
	}
	var output C.SytuiOutput
	var value C.SytuiError
	status := C.sytui_session_drain_cell_frame(ptr, &output, &value)
	if err := statusError(status, value); err != nil {
		return Output{}, err
	}
	result, copyErr := copyOutput(output)
	releaseErr := releaseOutput(&output)
	if copyErr != nil {
		return Output{}, copyErr
	}
	if releaseErr != nil {
		return Output{}, releaseErr
	}
	return result, nil
}

func copyOutput(output C.SytuiOutput) (Output, error) {
	if uint64(output.len) > uint64(maxInt()) {
		return Output{}, &Error{Code: StatusInternalError}
	}
	if output.len != 0 && output.bytes == nil {
		return Output{}, &Error{Code: StatusInternalError}
	}
	bytes := make([]byte, int(output.len))
	if len(bytes) > 0 {
		copy(bytes, unsafe.Slice((*byte)(unsafe.Pointer(output.bytes)), len(bytes)))
	}
	return Output{
		Bytes:       bytes,
		Transaction: uint64(output.transaction),
		Offset:      uint64(output.offset),
		Total:       uint64(output.total),
	}, nil
}

func releaseOutput(output *C.SytuiOutput) error {
	var value C.SytuiError
	status := C.sytui_output_release(output, &value)
	return statusError(status, value)
}
