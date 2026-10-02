package sytui

import (
	"context"
	"fmt"
)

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
		r.queue = append(r.queue, callbackWork{
			entry:         entry,
			event:         event,
			targetVersion: entry.targetVersion,
		})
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
// or with zero, the configured default is used. Cancellation and the current
// target are checked before each callback; an invocation already in progress
// is not interrupted.
func (r *CallbackRegistry) Dispatch(ctx context.Context, maximum ...int) (DispatchReport, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	limit, err := dispatchLimit(maximum, r.maxPerDispatch)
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
		r.mu.Lock()
		matchesCurrentTarget := work.targetVersion == work.entry.targetVersion &&
			matchesTarget(work.entry.target, work.event.Target)
		cancelled := work.entry.cancelled.Load()
		r.mu.Unlock()
		if cancelled || !matchesCurrentTarget {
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
	if _, err := dispatchLimit(maximum, r.maxPerDispatch); err != nil {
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
