package sytui

/*
#include "sytui_cabi.h"
*/
import "C"

import (
	"fmt"
	"runtime"
)

// DispatchKey routes one key through Rust's semantic dispatcher and returns
// the resulting authority snapshot. Modifiers use the names shift, alt,
// control, meta, super, and hyper.
func (s *Session) DispatchKey(key string, modifiers []string) (AuthoritySnapshot, error) {
	if len(key) == 0 || len(key) > NativeWireMaxTextBytes {
		return AuthoritySnapshot{}, fmt.Errorf("sytui: key length is outside the native limit")
	}
	bits, err := modifierBits(modifiers)
	if err != nil {
		return AuthoritySnapshot{}, err
	}
	if s == nil {
		return AuthoritySnapshot{}, &Error{Code: StatusInvalidHandle}
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	ptr, err := s.active()
	if err != nil {
		return AuthoritySnapshot{}, err
	}
	var snapshot C.SytuiSnapshot
	var value C.SytuiError
	keyBytes := []byte(key)
	status := C.sytui_session_dispatch_key(
		ptr,
		bytesPointer(keyBytes),
		C.uint64_t(len(keyBytes)),
		C.uint16_t(bits),
		&snapshot,
		&value,
	)
	runtime.KeepAlive(keyBytes)
	if err := statusError(status, value); err != nil {
		return AuthoritySnapshot{}, err
	}
	result, copyErr := copySnapshot(snapshot)
	releaseErr := releaseSnapshot(&snapshot)
	if copyErr != nil {
		return AuthoritySnapshot{}, copyErr
	}
	if releaseErr != nil {
		return AuthoritySnapshot{}, releaseErr
	}
	return result, nil
}

// DispatchFocus routes one generation-scoped focus transition through Rust's
// semantic dispatcher and returns the resulting authority snapshot. A blur
// may pass node and generation as zero to clear the current focus.
func (s *Session) DispatchFocus(node, generation uint64, focused bool) (AuthoritySnapshot, error) {
	if s == nil {
		return AuthoritySnapshot{}, &Error{Code: StatusInvalidHandle}
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	ptr, err := s.active()
	if err != nil {
		return AuthoritySnapshot{}, err
	}
	var snapshot C.SytuiSnapshot
	var value C.SytuiError
	status := C.sytui_session_dispatch_focus(
		ptr,
		C.uint64_t(node),
		C.uint64_t(generation),
		C.uint8_t(boolByte(focused)),
		&snapshot,
		&value,
	)
	if err := statusError(status, value); err != nil {
		return AuthoritySnapshot{}, err
	}
	result, copyErr := copySnapshot(snapshot)
	releaseErr := releaseSnapshot(&snapshot)
	if copyErr != nil {
		return AuthoritySnapshot{}, copyErr
	}
	if releaseErr != nil {
		return AuthoritySnapshot{}, releaseErr
	}
	return result, nil
}

func (s *Session) allocateTransaction() (uint64, error) {
	if s == nil {
		return 0, &Error{Code: StatusInvalidHandle}
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if _, err := s.active(); err != nil {
		return 0, err
	}
	return s.nextTransactionLocked()
}

func (s *Session) nextTransactionLocked() (uint64, error) {
	current := s.transactions.Load()
	if current == ^uint64(0) {
		return 0, ErrTransactionExhausted
	}
	next := current + 1
	s.transactions.Store(next)
	return next, nil
}

func (s *Session) observeTransactionLocked(transaction uint64) {
	s.reserveTransactionLocked(transaction)
	if transaction > s.lastAdmittedTransaction {
		s.lastAdmittedTransaction = transaction
	}
}

func (s *Session) reserveTransactionLocked(transaction uint64) {
	if transaction == 0 {
		return
	}
	for {
		current := s.transactions.Load()
		if transaction <= current || s.transactions.CompareAndSwap(current, transaction) {
			return
		}
	}
}

// Submit submits one complete encoded semantic mutation batch. The byte slice
// is borrowed only for the duration of this call.
func (s *Session) Submit(batch []byte) (CommitReceipt, error) {
	if uint64(len(batch)) > MaxBatchBytes {
		return CommitReceipt{}, invalidLimit(uint64(len(batch)), MaxBatchBytes)
	}
	if s == nil {
		return CommitReceipt{}, &Error{Code: StatusInvalidHandle}
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.submitLocked(batch, false)
}

// submitLocked crosses the C ABI while the session lock is held. Callers must
// hold s.mu so transaction allocation and native admission stay one ordered
// operation.
func (s *Session) submitLocked(bytes []byte, cellFrame bool) (CommitReceipt, error) {
	ptr, err := s.active()
	if err != nil {
		return CommitReceipt{}, err
	}
	var receipt C.SytuiCommitReceipt
	var value C.SytuiError
	var status C.SytuiStatus
	if cellFrame {
		status = C.sytui_session_submit_cell_frame(
			ptr,
			bytesPointer(bytes),
			C.uint64_t(len(bytes)),
			&receipt,
			&value,
		)
	} else {
		status = C.sytui_session_submit(
			ptr,
			bytesPointer(bytes),
			C.uint64_t(len(bytes)),
			&receipt,
			&value,
		)
	}
	runtime.KeepAlive(bytes)
	if err := statusError(status, value); err != nil {
		return CommitReceipt{}, err
	}
	s.observeTransactionLocked(uint64(receipt.transaction))
	return CommitReceipt{
		Accepted:    receipt.accepted != 0,
		Woke:        receipt.woke != 0,
		Queued:      uint32(receipt.queued),
		Transaction: uint64(receipt.transaction),
	}, nil
}

// submitBuilt admits a transaction built under the session lock. A non-zero
// reserved identity is reused only when it is still the session baseline;
// otherwise the prepared payload is rebased to the next identity before the
// native call. The builder must not call back into this session.
func (s *Session) submitBuilt(reserved uint64, cellFrame bool, build func(uint64) ([]byte, error)) (CommitReceipt, error) {
	if s == nil {
		return CommitReceipt{}, &Error{Code: StatusInvalidHandle}
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if _, err := s.active(); err != nil {
		return CommitReceipt{}, err
	}
	transaction := reserved
	if transaction == 0 || transaction != s.transactions.Load() || transaction <= s.lastAdmittedTransaction {
		var err error
		transaction, err = s.nextTransactionLocked()
		if err != nil {
			return CommitReceipt{}, err
		}
	}
	bytes, err := build(transaction)
	if err != nil {
		return CommitReceipt{}, err
	}
	maximum := MaxBatchBytes
	if cellFrame {
		maximum = MaxCellFrameBytes
	}
	if uint64(len(bytes)) > maximum {
		return CommitReceipt{}, invalidLimit(uint64(len(bytes)), maximum)
	}
	return s.submitLocked(bytes, cellFrame)
}

// SubmitCellFrame submits one complete external cell-frame snapshot. The
// frame bytes are borrowed only for the duration of this call and cross cgo
// once as one coarse buffer.
func (s *Session) SubmitCellFrame(frame []byte) (CommitReceipt, error) {
	if uint64(len(frame)) > MaxCellFrameBytes {
		return CommitReceipt{}, invalidLimit(uint64(len(frame)), MaxCellFrameBytes)
	}
	if s == nil {
		return CommitReceipt{}, &Error{Code: StatusInvalidHandle}
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.submitLocked(frame, true)
}

// SubmitBatch is an explicit alias for Submit.
func (s *Session) SubmitBatch(batch []byte) (CommitReceipt, error) { return s.Submit(batch) }
