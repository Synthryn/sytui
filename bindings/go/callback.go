package sytui

import (
	"context"
	"errors"
	"fmt"
	"runtime"
	"slices"
	"sync"
	"sync/atomic"
)

const (
	MaxCallbacks        = 4_096
	MaxPendingCallbacks = 4_096
	DefaultMaxDispatch  = 32
)

var (
	ErrCallbackClosed = errors.New("sytui: callback registry is closed")
	ErrDispatchActive = errors.New("sytui: callback dispatch is already active")
	ErrWorkerStarted  = errors.New("sytui: callback worker is already started")
	ErrNilCallback    = errors.New("sytui: callback must not be nil")
)

// Callback is invoked for a key or command event admitted by a registry.
type Callback func(Event)

// CallbackOptions bounds callback registration, queued work, and one dispatch
// turn. Zero values select the documented defaults.
type CallbackOptions struct {
	MaxCallbacks   int
	MaxPending     int
	MaxPerDispatch int
}

func normalizeCallbackOptions(options CallbackOptions) (CallbackOptions, error) {
	if options.MaxCallbacks == 0 {
		options.MaxCallbacks = MaxCallbacks
	}
	if options.MaxPending == 0 {
		options.MaxPending = MaxPendingCallbacks
	}
	if options.MaxPerDispatch == 0 {
		options.MaxPerDispatch = DefaultMaxDispatch
	}
	if options.MaxCallbacks < 1 || options.MaxCallbacks > MaxCallbacks {
		return CallbackOptions{}, fmt.Errorf("%w: max callbacks must be between 1 and %d", ErrInvalidLimit, MaxCallbacks)
	}
	if options.MaxPending < 1 || options.MaxPending > MaxPendingCallbacks {
		return CallbackOptions{}, fmt.Errorf("%w: max pending callbacks must be between 1 and %d", ErrInvalidLimit, MaxPendingCallbacks)
	}
	if options.MaxPerDispatch < 1 || options.MaxPerDispatch > MaxPendingCallbacks {
		return CallbackOptions{}, fmt.Errorf("%w: max per dispatch must be between 1 and %d", ErrInvalidLimit, MaxPendingCallbacks)
	}
	return options, nil
}

type callbackEntry struct {
	token     uint64
	callback  Callback
	target    *Target
	cancelled atomic.Bool
	invoke    sync.Mutex
}

type callbackWork struct {
	entry *callbackEntry
	event Event
}

// DispatchReport describes one bounded enqueue or dispatch operation.
type DispatchReport struct {
	Accepted   int
	Queued     int
	Dropped    int
	Ignored    int
	Dispatched int
	Errors     int
	Pending    int
	LastError  string
}

// CallbackRegistry owns callbacks and a bounded event queue. Token plus entry
// identity is the Go-side equivalent of a cgo.Handle; the C ABI never receives
// a Go pointer because callbacks are dispatched after event bytes are drained.
type CallbackRegistry struct {
	mu             sync.Mutex
	entries        map[uint64]*callbackEntry
	queue          []callbackWork
	nextToken      uint64
	maxCallbacks   int
	maxPending     int
	maxPerDispatch int
	closed         bool
	dispatching    bool
	lastError      string
	wake           chan struct{}
	dispatchWake   chan struct{}
	workerStarted  bool
	workerDone     chan struct{}
	workerCancel   context.CancelFunc
}

// NewCallbackRegistry creates a bounded callback registry.
func NewCallbackRegistry(options ...CallbackOptions) (*CallbackRegistry, error) {
	if len(options) > 1 {
		return nil, fmt.Errorf("%w: one options value is allowed", ErrInvalidLimit)
	}
	var selected CallbackOptions
	if len(options) == 1 {
		selected = options[0]
	}
	selected, err := normalizeCallbackOptions(selected)
	if err != nil {
		return nil, err
	}
	return &CallbackRegistry{
		entries:        make(map[uint64]*callbackEntry),
		nextToken:      1,
		maxCallbacks:   selected.MaxCallbacks,
		maxPending:     selected.MaxPending,
		maxPerDispatch: selected.MaxPerDispatch,
		wake:           make(chan struct{}, 1),
		dispatchWake:   make(chan struct{}, 1),
	}, nil
}

// NewRegistry is an alias for NewCallbackRegistry.
func NewRegistry(options ...CallbackOptions) (*CallbackRegistry, error) {
	return NewCallbackRegistry(options...)
}

func cloneTarget(target []*Target) (*Target, error) {
	if len(target) > 1 {
		return nil, fmt.Errorf("%w: one target is allowed", ErrInvalidLimit)
	}
	if len(target) == 0 || target[0] == nil {
		return nil, nil
	}
	value := *target[0]
	if value.Session == 0 || value.Node == 0 || value.Generation == 0 {
		return nil, errors.New("sytui: callback target values must be positive")
	}
	return &value, nil
}

// Register adds a callback and returns an opaque cancellation handle. An
// optional target restricts delivery to one generation-checked node.
func (r *CallbackRegistry) Register(callback Callback, target ...*Target) (*CallbackHandle, error) {
	return r.register(0, callback, target...)
}

// RegisterCallback is an explicit alias for Register.
func (r *CallbackRegistry) RegisterCallback(callback Callback, target ...*Target) (*CallbackHandle, error) {
	return r.Register(callback, target...)
}

// RegisterWithToken registers a callback under a token already embedded in a
// mutation tree.
func (r *CallbackRegistry) RegisterWithToken(token uint64, callback Callback, target ...*Target) (*CallbackHandle, error) {
	return r.register(token, callback, target...)
}

func (r *CallbackRegistry) register(token uint64, callback Callback, target ...*Target) (*CallbackHandle, error) {
	if callback == nil {
		return nil, ErrNilCallback
	}
	selectedTarget, err := cloneTarget(target)
	if err != nil {
		return nil, err
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.closed {
		return nil, ErrCallbackClosed
	}
	if token == 0 {
		token = r.allocateTokenLocked()
		if token == 0 {
			return nil, errors.New("sytui: callback token space is exhausted")
		}
	}
	if _, exists := r.entries[token]; exists {
		return nil, fmt.Errorf("sytui: callback token %d is already registered", token)
	}
	if len(r.entries) >= r.maxCallbacks {
		return nil, fmt.Errorf("%w: callback registry limit %d was exceeded", ErrInvalidLimit, r.maxCallbacks)
	}
	entry := &callbackEntry{token: token, callback: callback, target: selectedTarget}
	r.entries[token] = entry
	handle := &CallbackHandle{registry: r, entry: entry, token: token}
	runtime.SetFinalizer(handle, (*CallbackHandle).finalize)
	return handle, nil
}

func (r *CallbackRegistry) allocateTokenLocked() uint64 {
	start := r.nextToken
	if start == 0 {
		start = 1
	}
	token := start
	for {
		if token != 0 {
			if _, exists := r.entries[token]; !exists {
				r.nextToken = token + 1
				if r.nextToken == 0 {
					r.nextToken = 1
				}
				return token
			}
		}
		token++
		if token == 0 {
			token = 1
		}
		if token == start {
			return 0
		}
	}
}

// Enqueue decodes and admits one complete event batch without invoking a
// callback. Events without a matching registered token are ignored.
func (r *CallbackRegistry) Enqueue(bytes []byte) (DispatchReport, error) {
	batch, err := DecodeEventBatch(bytes)
	if err != nil {
		return DispatchReport{}, err
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.closed {
		return DispatchReport{}, ErrCallbackClosed
	}
	var report DispatchReport
	for _, event := range batch.Events {
		token, hasToken := event.CallbackToken()
		if !hasToken {
			report.Ignored++
			continue
		}
		entry, ok := r.entries[token]
		if !ok || !matchesTarget(entry.target, event.Target) || entry.cancelled.Load() {
			report.Ignored++
			continue
		}
		if len(r.queue) >= r.maxPending {
			report.Dropped++
			continue
		}
		r.queue = append(r.queue, callbackWork{entry: entry, event: event})
		report.Accepted++
	}
	report.Queued = len(r.queue)
	report.Pending = len(r.queue)
	if report.Accepted > 0 {
		r.signal()
	}
	return report, nil
}

// EnqueueEvents is an alias for Enqueue.
func (r *CallbackRegistry) EnqueueEvents(bytes []byte) (DispatchReport, error) {
	return r.Enqueue(bytes)
}

// Dispatch invokes at most the configured callback budget. With no argument,
// or with zero, the configured default is used. Cancellation is checked before
// each callback; an invocation already in progress is not interrupted.
func (r *CallbackRegistry) Dispatch(ctx context.Context, maximum ...int) (DispatchReport, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	limit, err := dispatchLimit(maximum)
	if err != nil {
		return DispatchReport{}, err
	}
	r.mu.Lock()
	if r.closed {
		r.mu.Unlock()
		return DispatchReport{}, ErrCallbackClosed
	}
	if r.dispatching {
		r.mu.Unlock()
		return r.finishReport(DispatchReport{}), ErrDispatchActive
	}
	r.dispatching = true
	r.mu.Unlock()
	defer func() {
		r.mu.Lock()
		r.dispatching = false
		r.mu.Unlock()
		r.signalDispatch()
	}()

	var report DispatchReport
	for report.Dispatched < limit {
		if err := ctx.Err(); err != nil {
			return r.finishReport(report), err
		}
		work, ok := r.pop()
		if !ok {
			break
		}
		work.entry.invoke.Lock()
		if work.entry.cancelled.Load() {
			work.entry.invoke.Unlock()
			report.Ignored++
			continue
		}
		report.Dispatched++
		if panicValue := invokeCallback(work.entry.callback, work.event); panicValue != nil {
			report.Errors++
			report.LastError = fmt.Sprintf("callback panicked: %v", panicValue)
			r.rememberError(report.LastError)
		}
		work.entry.invoke.Unlock()
	}
	return r.finishReport(report), nil
}

// DispatchEvents admits and dispatches one batch in the calling Go goroutine.
// The limit and context are checked before admission. If cancellation or a
// concurrent dispatcher wins after admission, admitted events remain queued;
// the returned report still includes both admission and partial dispatch.
func (r *CallbackRegistry) DispatchEvents(ctx context.Context, bytes []byte, maximum ...int) (DispatchReport, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	if _, err := dispatchLimit(maximum); err != nil {
		return DispatchReport{}, err
	}
	if err := ctx.Err(); err != nil {
		return DispatchReport{}, err
	}
	report, err := r.Enqueue(bytes)
	if err != nil {
		return DispatchReport{}, err
	}
	dispatched, err := r.Dispatch(ctx, maximum...)
	return mergeDispatchReports(report, dispatched), err
}

func mergeDispatchReports(admitted, dispatched DispatchReport) DispatchReport {
	admitted.Ignored += dispatched.Ignored
	admitted.Dispatched += dispatched.Dispatched
	admitted.Errors += dispatched.Errors
	if dispatched.LastError != "" {
		admitted.LastError = dispatched.LastError
	}
	admitted.Queued = dispatched.Queued
	admitted.Pending = dispatched.Pending
	return admitted
}

func dispatchLimit(values []int) (int, error) {
	if len(values) > 1 {
		return 0, fmt.Errorf("%w: one dispatch limit is allowed", ErrInvalidLimit)
	}
	if len(values) == 0 || values[0] == 0 {
		return DefaultMaxDispatch, nil
	}
	if values[0] < 0 || values[0] > MaxPendingCallbacks {
		return 0, fmt.Errorf("%w: dispatch limit must be between 1 and %d", ErrInvalidLimit, MaxPendingCallbacks)
	}
	return values[0], nil
}

func (r *CallbackRegistry) pop() (callbackWork, bool) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if len(r.queue) == 0 {
		return callbackWork{}, false
	}
	work := r.queue[0]
	copy(r.queue, r.queue[1:])
	var zero callbackWork
	r.queue[len(r.queue)-1] = zero
	r.queue = r.queue[:len(r.queue)-1]
	return work, true
}

func (r *CallbackRegistry) finishReport(report DispatchReport) DispatchReport {
	r.mu.Lock()
	report.Queued = len(r.queue)
	report.Pending = len(r.queue)
	if report.LastError == "" {
		report.LastError = r.lastError
	}
	r.mu.Unlock()
	return report
}

func invokeCallback(callback Callback, event Event) (panicValue any) {
	defer func() { panicValue = recover() }()
	callback(event)
	return nil
}

func (r *CallbackRegistry) rememberError(value string) {
	r.mu.Lock()
	r.lastError = value
	r.mu.Unlock()
}

func (r *CallbackRegistry) signal() {
	select {
	case r.wake <- struct{}{}:
	default:
	}
}

func (r *CallbackRegistry) signalDispatch() {
	select {
	case r.dispatchWake <- struct{}{}:
	default:
	}
}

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
	// Work admitted for the previous generation must not be delivered after a
	// retarget; callers can enqueue a fresh event for the new target.
	r.removeQueuedLocked(entry)
	return true
}

// Pending returns the number of queued callback events.
func (r *CallbackRegistry) Pending() int {
	if r == nil {
		return 0
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	return len(r.queue)
}

// Size returns the number of registered callbacks.
func (r *CallbackRegistry) Size() int {
	if r == nil {
		return 0
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	return len(r.entries)
}

// Closed reports whether Close has been called.
func (r *CallbackRegistry) Closed() bool {
	if r == nil {
		return true
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.closed
}

// LastError returns the latest recovered callback panic, if any.
func (r *CallbackRegistry) LastError() string {
	if r == nil {
		return ""
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.lastError
}

// ClearError forgets the latest recovered callback panic.
func (r *CallbackRegistry) ClearError() {
	if r == nil {
		return
	}
	r.mu.Lock()
	r.lastError = ""
	r.mu.Unlock()
}

func (r *CallbackRegistry) removeQueuedLocked(entry *callbackEntry) {
	r.queue = slices.DeleteFunc(r.queue, func(work callbackWork) bool {
		return work.entry == entry
	})
}

func targetsEqual(left, right *Target) bool {
	if left == nil || right == nil {
		return left == nil && right == nil
	}
	return *left == *right
}

func matchesTarget(registered, event *Target) bool {
	return registered == nil || targetsEqual(registered, event)
}

// CallbackHandle identifies one registration. Disposing a stale handle never
// removes a newer registration that reused the same token.
type CallbackHandle struct {
	registry *CallbackRegistry
	entry    *callbackEntry
	token    uint64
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
