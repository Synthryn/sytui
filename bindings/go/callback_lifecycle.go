package sytui

import (
	"context"
	"errors"
	"runtime"
	"slices"
)

// Start runs bounded callback dispatch on one Go-owned goroutine until ctx is
// canceled or the registry is closed.
func (r *CallbackRegistry) Start(ctx context.Context) error {
	if ctx == nil {
		return errors.New("sytui: callback worker context must not be nil")
	}
	r.mu.Lock()
	if r.closed {
		r.mu.Unlock()
		return ErrCallbackClosed
	}
	if r.workerStarted {
		r.mu.Unlock()
		return ErrWorkerStarted
	}
	workerContext, cancel := context.WithCancel(ctx)
	r.workerStarted = true
	r.workerCancel = cancel
	r.workerDone = make(chan struct{})
	done := r.workerDone
	pending := len(r.queue) != 0
	r.mu.Unlock()
	if pending {
		r.signal()
	}
	go func() {
		defer func() {
			r.mu.Lock()
			pending := len(r.queue) != 0 && !r.closed
			if r.workerDone == done {
				r.workerStarted = false
				r.workerCancel = nil
				r.workerDone = nil
			}
			r.mu.Unlock()
			if pending {
				r.signal()
			}
			close(done)
		}()
		for {
			select {
			case <-workerContext.Done():
				return
			case <-r.wake:
			}
			for {
				report, err := r.Dispatch(workerContext)
				if err != nil {
					if errors.Is(err, ErrDispatchActive) {
						select {
						case <-workerContext.Done():
							return
						case <-r.dispatchWake:
							continue
						}
					}
					return
				}
				if report.Pending == 0 {
					break
				}
			}
		}
	}()
	return nil
}

// Done returns the worker completion channel, or nil when no worker is active.
func (r *CallbackRegistry) Done() <-chan struct{} {
	if r == nil {
		return nil
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.workerDone
}

// Close drops all registrations and queued work. Any callback already running
// is allowed to return, but no later queue item can invoke that callback.
func (r *CallbackRegistry) Close() error {
	if r == nil {
		return nil
	}
	r.mu.Lock()
	if r.closed {
		r.mu.Unlock()
		return nil
	}
	r.closed = true
	for _, entry := range r.entries {
		entry.cancelled.Store(true)
	}
	r.entries = make(map[uint64]*callbackEntry)
	r.queue = nil
	cancel := r.workerCancel
	r.workerCancel = nil
	r.mu.Unlock()
	if cancel != nil {
		cancel()
	}
	return nil
}

// Cancel unregisters a callback and removes queued work for its token.
func (r *CallbackRegistry) Cancel(token uint64) bool {
	if r == nil {
		return false
	}
	r.mu.Lock()
	entry, ok := r.entries[token]
	if !ok {
		r.mu.Unlock()
		return false
	}
	delete(r.entries, token)
	r.removeQueuedLocked(entry)
	entry.cancelled.Store(true)
	r.mu.Unlock()
	return true
}

// Unregister is an alias for Cancel.
func (r *CallbackRegistry) Unregister(token uint64) bool { return r.Cancel(token) }

// Retarget binds an existing callback to a new generation-checked node. Any
// queued work admitted for the previous target is discarded.
func (r *CallbackRegistry) Retarget(token uint64, target *Target) bool {
	return r.retarget(token, nil, target)
}

func (r *CallbackRegistry) retarget(token uint64, expected *callbackEntry, target *Target) bool {
	if r == nil {
		return false
	}
	selected, err := cloneTarget([]*Target{target})
	if err != nil {
		return false
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	entry, ok := r.entries[token]
	if !ok || entry.cancelled.Load() || (expected != nil && entry != expected) {
		return false
	}
	entry.target = selected
	entry.targetVersion++
	// Work admitted for the previous generation must not be delivered after a
	// retarget; callers can enqueue a fresh event for the new target.
	r.removeQueuedLocked(entry)
	return true
}

func (r *CallbackRegistry) removeQueuedLocked(entry *callbackEntry) {
	r.queue = slices.DeleteFunc(r.queue, func(work callbackWork) bool {
		return work.entry == entry
	})
}

func (h *CallbackHandle) finalize() {
	_ = h.Cancel()
}

// Token returns the stable callback token.
func (h *CallbackHandle) Token() uint64 {
	if h == nil {
		return 0
	}
	return h.token
}

// Disposed reports whether the registration no longer exists.
func (h *CallbackHandle) Disposed() bool {
	if h == nil || h.registry == nil || h.entry == nil {
		return true
	}
	if h.entryCanceled(h.entry) {
		return true
	}
	h.registry.mu.Lock()
	defer h.registry.mu.Unlock()
	entry, ok := h.registry.entries[h.token]
	return !ok || entry != h.entry || h.registry.closed
}

func (h *CallbackHandle) entryCanceled(entry *callbackEntry) bool {
	return entry == nil || entry.cancelled.Load()
}

// Cancel disposes this registration and removes queued events.
func (h *CallbackHandle) Cancel() bool {
	if h == nil || h.registry == nil || h.entry == nil {
		return false
	}
	runtime.SetFinalizer(h, nil)
	r := h.registry
	r.mu.Lock()
	entry, ok := r.entries[h.token]
	if !ok || entry != h.entry {
		r.mu.Unlock()
		return false
	}
	delete(r.entries, h.token)
	r.removeQueuedLocked(h.entry)
	h.entry.cancelled.Store(true)
	r.mu.Unlock()
	return true
}

// Close is an alias for Cancel.
func (h *CallbackHandle) Close() bool { return h.Cancel() }

// Dispose is an alias for Cancel.
func (h *CallbackHandle) Dispose() bool { return h.Cancel() }

// Retarget binds this callback to a new generation-checked node.
func (h *CallbackHandle) Retarget(target *Target) bool {
	if h == nil || h.registry == nil || h.entry == nil {
		return false
	}
	return h.registry.retarget(h.token, h.entry, target)
}
