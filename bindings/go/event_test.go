package sytui

import (
	"context"
	"encoding/binary"
	"errors"
	"runtime"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func putEventU16(bytes []byte, value uint16) []byte {
	var encoded [2]byte
	binary.LittleEndian.PutUint16(encoded[:], value)
	return append(bytes, encoded[:]...)
}

func putEventU64(bytes []byte, value uint64) []byte {
	var encoded [8]byte
	binary.LittleEndian.PutUint64(encoded[:], value)
	return append(bytes, encoded[:]...)
}

func putEventText(bytes []byte, value string) []byte {
	var encoded [4]byte
	binary.LittleEndian.PutUint32(encoded[:], uint32(len(value)))
	bytes = append(bytes, encoded[:]...)
	return append(bytes, value...)
}

func keyEventBatch(sequence, token uint64) []byte {
	bytes := []byte{'S', 'Y', 'T', 'E', 0, 0, 5, 0, 1, 0}
	bytes = append(bytes, 1)
	bytes = putEventU64(bytes, sequence)
	bytes = append(bytes, 0, 1)
	bytes = putEventU64(bytes, token)
	bytes = putEventText(bytes, "Enter")
	bytes = append(bytes, 0)
	bytes = putEventU16(bytes, 0)
	return append(bytes, 0)
}

func targetedKeyEventBatch(sequence, token uint64, target Target) []byte {
	bytes := []byte{'S', 'Y', 'T', 'E', 0, 0, 5, 0, 1, 0}
	bytes = append(bytes, 1)
	bytes = putEventU64(bytes, sequence)
	bytes = append(bytes, 1)
	bytes = putEventU64(bytes, target.Session)
	bytes = putEventU64(bytes, target.Node)
	bytes = putEventU64(bytes, target.Generation)
	bytes = append(bytes, 1)
	bytes = putEventU64(bytes, token)
	bytes = putEventText(bytes, "Enter")
	bytes = append(bytes, 0)
	bytes = putEventU16(bytes, 0)
	return append(bytes, 0)
}

func TestDecodeEventBatchAndRejectsMalformedInput(t *testing.T) {
	batch, err := DecodeEventBatch(keyEventBatch(7, 11))
	if err != nil {
		t.Fatalf("decode event batch: %v", err)
	}
	if batch.Revision != (Version{Major: 0, Minor: 5}) || len(batch.Events) != 1 {
		t.Fatalf("unexpected batch metadata: %+v", batch)
	}
	event := batch.Events[0]
	if event.Kind != EventKey || event.Sequence != 7 || event.Key != "Enter" || event.Token != 11 || !event.HasToken {
		t.Fatalf("unexpected event: %+v", event)
	}
	if token, ok := event.CallbackToken(); !ok || token != 11 {
		t.Fatalf("callback token = %d, %t", token, ok)
	}
	for _, malformed := range [][]byte{
		{},
		[]byte("not an event"),
		append(append([]byte(nil), keyEventBatch(7, 11)...), 0),
	} {
		if _, err := DecodeEventBatch(malformed); err == nil {
			t.Fatalf("malformed event batch was accepted: %x", malformed)
		}
	}
}

func TestDecodeEventBatchGatesExtendedModifiersByRevision(t *testing.T) {
	legacy := keyEventBatch(7, 11)
	binary.LittleEndian.PutUint16(legacy[6:8], 4)
	binary.LittleEndian.PutUint16(legacy[39:41], ModifierSuper|ModifierHyper)
	if _, err := DecodeEventBatch(legacy); err == nil {
		t.Fatal("legacy event revision accepted extended modifier bits")
	}

	current := append([]byte(nil), legacy...)
	binary.LittleEndian.PutUint16(current[6:8], 5)
	batch, err := DecodeEventBatch(current)
	if err != nil {
		t.Fatalf("current event revision rejected extended modifier bits: %v", err)
	}
	if got := batch.Events[0].Modifiers; got != ModifierSuper|ModifierHyper {
		t.Fatalf("extended modifiers = %#x", got)
	}
}

func TestCallbackCancellationDropsQueuedEvents(t *testing.T) {
	registry, err := NewCallbackRegistry(CallbackOptions{MaxPending: 1, MaxPerDispatch: 1})
	if err != nil {
		t.Fatalf("new registry: %v", err)
	}
	var calls atomic.Int32
	handle, err := registry.RegisterWithToken(11, func(Event) { calls.Add(1) })
	if err != nil {
		t.Fatalf("register callback: %v", err)
	}
	first, err := registry.Enqueue(keyEventBatch(1, handle.Token()))
	if err != nil || first.Accepted != 1 {
		t.Fatalf("first enqueue = %+v, %v", first, err)
	}
	second, err := registry.Enqueue(keyEventBatch(2, handle.Token()))
	if err != nil || second.Dropped != 1 {
		t.Fatalf("second enqueue = %+v, %v", second, err)
	}
	if !handle.Cancel() || registry.Pending() != 0 || !handle.Disposed() {
		t.Fatalf("cancel did not remove queued callback")
	}
	if report, err := registry.Dispatch(context.Background()); err != nil || report.Dispatched != 0 || calls.Load() != 0 {
		t.Fatalf("dispatch after cancellation = %+v, %v, calls=%d", report, err, calls.Load())
	}
	if report, err := registry.Enqueue(keyEventBatch(3, handle.Token())); err != nil || report.Ignored != 1 {
		t.Fatalf("enqueue after cancellation = %+v, %v", report, err)
	}
}

func TestDispatchEventsPreflightsAndReportsAdmissionOnContention(t *testing.T) {
	registry, err := NewCallbackRegistry(CallbackOptions{MaxPending: 4, MaxPerDispatch: 1})
	if err != nil {
		t.Fatalf("new registry: %v", err)
	}
	handle, err := registry.RegisterWithToken(12, func(Event) {})
	if err != nil {
		t.Fatalf("register callback: %v", err)
	}
	cancelled, cancel := context.WithCancel(context.Background())
	cancel()
	report, err := registry.DispatchEvents(cancelled, keyEventBatch(1, handle.Token()), 1)
	if !errors.Is(err, context.Canceled) || report.Accepted != 0 || registry.Pending() != 0 {
		t.Fatalf("pre-cancelled dispatch = %+v, %v, pending=%d", report, err, registry.Pending())
	}
	if _, err := registry.DispatchEvents(context.Background(), keyEventBatch(2, handle.Token()), -1); !errors.Is(err, ErrInvalidLimit) || registry.Pending() != 0 {
		t.Fatalf("invalid limit admission = %v, pending=%d", err, registry.Pending())
	}
	registry.mu.Lock()
	registry.dispatching = true
	registry.mu.Unlock()
	report, err = registry.DispatchEvents(context.Background(), keyEventBatch(3, handle.Token()), 1)
	registry.mu.Lock()
	registry.dispatching = false
	registry.mu.Unlock()
	if !errors.Is(err, ErrDispatchActive) || report.Accepted != 1 || report.Pending != 1 {
		t.Fatalf("contended dispatch = %+v, %v", report, err)
	}
	if report, err := registry.Dispatch(context.Background(), 1); err != nil || report.Dispatched != 1 {
		t.Fatalf("admitted event dispatch = %+v, %v", report, err)
	}
}

func TestCallbackHandleDoesNotCancelReplacement(t *testing.T) {
	registry, err := NewCallbackRegistry()
	if err != nil {
		t.Fatalf("new registry: %v", err)
	}
	var oldCalls, newCalls atomic.Int32
	old, err := registry.RegisterWithToken(21, func(Event) { oldCalls.Add(1) })
	if err != nil {
		t.Fatalf("register old callback: %v", err)
	}
	if !old.Cancel() {
		t.Fatal("cancel old callback")
	}
	current, err := registry.RegisterWithToken(21, func(Event) { newCalls.Add(1) })
	if err != nil {
		t.Fatalf("register replacement: %v", err)
	}
	if old.Cancel() || current.Disposed() {
		t.Fatal("stale handle changed replacement")
	}
	if _, err := registry.Enqueue(keyEventBatch(1, current.Token())); err != nil {
		t.Fatalf("enqueue replacement: %v", err)
	}
	if _, err := registry.Dispatch(context.Background()); err != nil {
		t.Fatalf("dispatch replacement: %v", err)
	}
	if oldCalls.Load() != 0 || newCalls.Load() != 1 {
		t.Fatalf("old/new calls = %d/%d", oldCalls.Load(), newCalls.Load())
	}
}

func TestCallbackHandleDoesNotRetargetReplacement(t *testing.T) {
	registry, err := NewCallbackRegistry()
	if err != nil {
		t.Fatalf("new registry: %v", err)
	}
	var oldCalls, newCalls atomic.Int32
	old, err := registry.RegisterWithToken(22, func(Event) { oldCalls.Add(1) })
	if err != nil {
		t.Fatalf("register old callback: %v", err)
	}
	if !old.Cancel() {
		t.Fatal("cancel old callback")
	}
	replacementTarget := Target{Session: 1, Node: 2, Generation: 1}
	current, err := registry.RegisterWithToken(22, func(Event) { newCalls.Add(1) }, &replacementTarget)
	if err != nil {
		t.Fatalf("register replacement: %v", err)
	}
	if old.Retarget(&Target{Session: 3, Node: 4, Generation: 1}) {
		t.Fatal("stale handle retargeted replacement")
	}
	if _, err := registry.Enqueue(targetedKeyEventBatch(1, current.Token(), replacementTarget)); err != nil {
		t.Fatalf("enqueue replacement: %v", err)
	}
	if report, err := registry.Dispatch(context.Background()); err != nil || report.Dispatched != 1 || oldCalls.Load() != 0 || newCalls.Load() != 1 {
		t.Fatalf("dispatch replacement = %+v, %v, old/new calls=%d/%d", report, err, oldCalls.Load(), newCalls.Load())
	}
}

func TestCallbackTargetFiltersOnlyWhenRegistered(t *testing.T) {
	registry, err := NewCallbackRegistry()
	if err != nil {
		t.Fatalf("new registry: %v", err)
	}
	var wildcard, targeted atomic.Int32
	wildcardHandle, err := registry.RegisterWithToken(41, func(Event) { wildcard.Add(1) })
	if err != nil {
		t.Fatalf("register wildcard callback: %v", err)
	}
	target := &Target{Session: 1, Node: 2, Generation: 1}
	targetedHandle, err := registry.RegisterWithToken(42, func(Event) { targeted.Add(1) }, target)
	if err != nil {
		t.Fatalf("register targeted callback: %v", err)
	}
	batch := targetedKeyEventBatch(1, wildcardHandle.Token(), *target)
	if _, err := registry.Enqueue(batch); err != nil {
		t.Fatalf("enqueue wildcard target: %v", err)
	}
	second := targetedKeyEventBatch(2, targetedHandle.Token(), *target)
	if _, err := registry.Enqueue(second); err != nil {
		t.Fatalf("enqueue targeted event: %v", err)
	}
	if _, err := registry.Dispatch(context.Background()); err != nil {
		t.Fatalf("dispatch targeted events: %v", err)
	}
	if wildcard.Load() != 1 || targeted.Load() != 1 {
		t.Fatalf("wildcard/targeted calls = %d/%d", wildcard.Load(), targeted.Load())
	}
}

func TestCallbackDispatchUsesConfiguredDefaultLimit(t *testing.T) {
	registry, err := NewCallbackRegistry(CallbackOptions{MaxPerDispatch: 1})
	if err != nil {
		t.Fatalf("new registry: %v", err)
	}
	defer registry.Close()

	var calls atomic.Int32
	handle, err := registry.RegisterWithToken(45, func(Event) { calls.Add(1) })
	if err != nil {
		t.Fatalf("register callback: %v", err)
	}
	for sequence := uint64(1); sequence <= 3; sequence++ {
		if _, err := registry.Enqueue(keyEventBatch(sequence, handle.Token())); err != nil {
			t.Fatalf("enqueue event %d: %v", sequence, err)
		}
	}

	if report, err := registry.Dispatch(context.Background(), 2); err != nil || report.Dispatched != 2 || report.Pending != 1 {
		t.Fatalf("explicit dispatch = %+v, %v", report, err)
	}
	if report, err := registry.Dispatch(context.Background()); err != nil || report.Dispatched != 1 || report.Pending != 0 {
		t.Fatalf("default dispatch = %+v, %v", report, err)
	}

	for sequence := uint64(4); sequence <= 5; sequence++ {
		if _, err := registry.Enqueue(keyEventBatch(sequence, handle.Token())); err != nil {
			t.Fatalf("enqueue event %d: %v", sequence, err)
		}
	}
	if report, err := registry.Dispatch(context.Background(), 0); err != nil || report.Dispatched != 1 || report.Pending != 1 {
		t.Fatalf("zero-limit dispatch = %+v, %v", report, err)
	}
	if calls.Load() != 4 {
		t.Fatalf("callback calls = %d, want 4", calls.Load())
	}
}

func TestCallbackRetargetDropsDequeuedContendedWork(t *testing.T) {
	registry, err := NewCallbackRegistry(CallbackOptions{MaxPerDispatch: 2})
	if err != nil {
		t.Fatalf("new registry: %v", err)
	}
	defer registry.Close()

	oldTarget := Target{Session: 1, Node: 2, Generation: 1}
	newTarget := Target{Session: 1, Node: 3, Generation: 1}
	delivered := make(chan uint64, 2)
	handle, err := registry.RegisterWithToken(43, func(event Event) {
		delivered <- event.Sequence
	}, &oldTarget)
	if err != nil {
		t.Fatalf("register callback: %v", err)
	}
	if _, err := registry.Enqueue(targetedKeyEventBatch(1, handle.Token(), oldTarget)); err != nil {
		t.Fatalf("enqueue old target: %v", err)
	}

	handle.entry.invoke.Lock()
	locked := true
	defer func() {
		if locked {
			handle.entry.invoke.Unlock()
		}
	}()

	type dispatchResult struct {
		report DispatchReport
		err    error
	}
	dispatched := make(chan dispatchResult, 1)
	go func() {
		report, err := registry.Dispatch(context.Background(), 2)
		dispatched <- dispatchResult{report: report, err: err}
	}()

	deadline := time.After(time.Second)
	for registry.Pending() != 0 {
		select {
		case <-deadline:
			t.Fatal("dispatch did not dequeue work")
		default:
			runtime.Gosched()
		}
	}
	if !handle.Retarget(nil) {
		t.Fatal("retarget callback")
	}
	if _, err := registry.Enqueue(targetedKeyEventBatch(2, handle.Token(), newTarget)); err != nil {
		t.Fatalf("enqueue new target: %v", err)
	}
	handle.entry.invoke.Unlock()
	locked = false

	select {
	case result := <-dispatched:
		if result.err != nil || result.report.Ignored != 1 || result.report.Dispatched != 1 || result.report.Pending != 0 {
			t.Fatalf("dispatch after retarget = %+v, %v", result.report, result.err)
		}
	case <-time.After(time.Second):
		t.Fatal("dispatch did not finish after releasing callback lock")
	}
	select {
	case sequence := <-delivered:
		if sequence != 2 {
			t.Fatalf("delivered sequence = %d, want fresh target event 2", sequence)
		}
	default:
		t.Fatal("fresh target callback was not delivered")
	}
	select {
	case sequence := <-delivered:
		t.Fatalf("stale callback delivered sequence %d", sequence)
	default:
	}
}

func TestCallbackRetargetConcurrentWithEnqueueAndDispatch(t *testing.T) {
	registry, err := NewCallbackRegistry(CallbackOptions{MaxPending: 64, MaxPerDispatch: 16})
	if err != nil {
		t.Fatalf("new registry: %v", err)
	}
	defer registry.Close()

	targets := [...]Target{
		{Session: 1, Node: 2, Generation: 1},
		{Session: 1, Node: 3, Generation: 1},
	}
	handle, err := registry.RegisterWithToken(44, func(Event) {}, &targets[0])
	if err != nil {
		t.Fatalf("register callback: %v", err)
	}

	start := make(chan struct{})
	var workers sync.WaitGroup
	workers.Add(2)
	go func() {
		defer workers.Done()
		<-start
		for i := range 1_000 {
			if !handle.Retarget(&targets[i%len(targets)]) {
				t.Error("retarget callback failed")
				return
			}
		}
	}()
	go func() {
		defer workers.Done()
		<-start
		for i := range 1_000 {
			if _, err := registry.Enqueue(targetedKeyEventBatch(uint64(i+1), handle.Token(), targets[i%len(targets)])); err != nil {
				t.Errorf("enqueue target %d: %v", i%len(targets), err)
				return
			}
			if _, err := registry.Dispatch(context.Background(), 16); err != nil {
				t.Errorf("dispatch target %d: %v", i%len(targets), err)
				return
			}
		}
	}()
	close(start)
	workers.Wait()
	if report, err := registry.Dispatch(context.Background()); err != nil || report.Pending != 0 {
		t.Fatalf("final dispatch = %+v, %v", report, err)
	}
}

func TestCallbackCancellationClearsRemovedQueueTail(t *testing.T) {
	registry, err := NewCallbackRegistry(CallbackOptions{MaxPending: 4})
	if err != nil {
		t.Fatalf("new registry: %v", err)
	}
	first, err := registry.RegisterWithToken(51, func(Event) {})
	if err != nil {
		t.Fatalf("register first callback: %v", err)
	}
	second, err := registry.RegisterWithToken(52, func(Event) {})
	if err != nil {
		t.Fatalf("register second callback: %v", err)
	}
	if _, err := registry.Enqueue(keyEventBatch(1, first.Token())); err != nil {
		t.Fatalf("enqueue first callback: %v", err)
	}
	if _, err := registry.Enqueue(keyEventBatch(2, second.Token())); err != nil {
		t.Fatalf("enqueue second callback: %v", err)
	}
	registry.mu.Lock()
	capacity := cap(registry.queue)
	registry.mu.Unlock()
	if !first.Cancel() {
		t.Fatal("cancel first callback")
	}
	registry.mu.Lock()
	for _, work := range registry.queue[len(registry.queue):capacity] {
		if work != (callbackWork{}) {
			registry.mu.Unlock()
			t.Fatal("removed callback remained in queue backing storage")
		}
	}
	registry.mu.Unlock()
	if _, err := registry.Dispatch(context.Background(), 1); err != nil {
		t.Fatalf("dispatch surviving callback: %v", err)
	}
	second.Cancel()
}

func TestCallbackWorkerRunsOnGoGoroutineAndCloses(t *testing.T) {
	registry, err := NewCallbackRegistry(CallbackOptions{MaxPerDispatch: 1})
	if err != nil {
		t.Fatalf("new registry: %v", err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	if err := registry.Start(ctx); err != nil {
		t.Fatalf("start worker: %v", err)
	}
	delivered := make(chan struct{}, 1)
	handle, err := registry.RegisterWithToken(31, func(Event) { delivered <- struct{}{} })
	if err != nil {
		t.Fatalf("register callback: %v", err)
	}
	if _, err := registry.Enqueue(keyEventBatch(1, handle.Token())); err != nil {
		t.Fatalf("enqueue worker event: %v", err)
	}
	select {
	case <-delivered:
	case <-time.After(time.Second):
		t.Fatal("worker did not dispatch callback")
	}
	if err := registry.Close(); err != nil {
		t.Fatalf("close registry: %v", err)
	}
	if _, err := registry.Enqueue(keyEventBatch(2, handle.Token())); !errors.Is(err, ErrCallbackClosed) {
		t.Fatalf("enqueue after close = %v", err)
	}
	if !registry.Closed() {
		t.Fatal("registry is not closed")
	}
}

func TestCallbackWorkerRearmsAfterContentionAndContextExit(t *testing.T) {
	registry, err := NewCallbackRegistry(CallbackOptions{MaxPending: 8, MaxPerDispatch: 1})
	if err != nil {
		t.Fatalf("new registry: %v", err)
	}
	defer registry.Close()
	entered := make(chan struct{})
	release := make(chan struct{})
	delivered := make(chan uint64, 4)
	var calls atomic.Int32
	handle, err := registry.RegisterWithToken(61, func(event Event) {
		if calls.Add(1) == 1 {
			close(entered)
			<-release
		}
		delivered <- event.Sequence
	})
	if err != nil {
		t.Fatalf("register callback: %v", err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	if err := registry.Start(ctx); err != nil {
		t.Fatalf("start worker: %v", err)
	}
	if _, err := registry.Enqueue(keyEventBatch(1, handle.Token())); err != nil {
		t.Fatalf("enqueue first event: %v", err)
	}
	select {
	case <-entered:
	case <-time.After(time.Second):
		t.Fatal("worker did not enter first callback")
	}
	if _, err := registry.Enqueue(keyEventBatch(2, handle.Token())); err != nil {
		t.Fatalf("enqueue contended event: %v", err)
	}
	if _, err := registry.Dispatch(ctx, 1); !errors.Is(err, ErrDispatchActive) {
		t.Fatalf("contending dispatch error = %v", err)
	}
	close(release)
	for expected := uint64(1); expected <= 2; expected++ {
		select {
		case sequence := <-delivered:
			if sequence != expected {
				t.Fatalf("delivered sequence = %d, want %d", sequence, expected)
			}
		case <-time.After(time.Second):
			t.Fatalf("worker did not deliver sequence %d", expected)
		}
	}
	done := registry.Done()
	cancel()
	select {
	case <-done:
	case <-time.After(time.Second):
		t.Fatal("worker did not stop after context cancellation")
	}
	if registry.Done() != nil {
		t.Fatal("inactive worker retained a completion channel")
	}
	ctx, cancel = context.WithCancel(context.Background())
	defer cancel()
	if err := registry.Start(ctx); err != nil {
		t.Fatalf("restart worker: %v", err)
	}
	if _, err := registry.Enqueue(keyEventBatch(3, handle.Token())); err != nil {
		t.Fatalf("enqueue after restart: %v", err)
	}
	select {
	case sequence := <-delivered:
		if sequence != 3 {
			t.Fatalf("restarted worker delivered sequence = %d", sequence)
		}
	case <-time.After(time.Second):
		t.Fatal("restarted worker did not deliver callback")
	}
}

func TestCallbackWorkerRestartsWithPendingWorkAfterCancellation(t *testing.T) {
	registry, err := NewCallbackRegistry(CallbackOptions{MaxPending: 4, MaxPerDispatch: 1})
	if err != nil {
		t.Fatalf("new registry: %v", err)
	}
	defer registry.Close()
	entered := make(chan struct{})
	release := make(chan struct{})
	delivered := make(chan uint64, 2)
	var calls atomic.Int32
	handle, err := registry.RegisterWithToken(71, func(event Event) {
		if calls.Add(1) == 1 {
			close(entered)
			<-release
		}
		delivered <- event.Sequence
	})
	if err != nil {
		t.Fatalf("register callback: %v", err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	if err := registry.Start(ctx); err != nil {
		t.Fatalf("start worker: %v", err)
	}
	if _, err := registry.Enqueue(keyEventBatch(1, handle.Token())); err != nil {
		t.Fatalf("enqueue first event: %v", err)
	}
	select {
	case <-entered:
	case <-time.After(time.Second):
		t.Fatal("worker did not enter first callback")
	}
	if _, err := registry.Enqueue(keyEventBatch(2, handle.Token())); err != nil {
		t.Fatalf("enqueue pending event: %v", err)
	}
	done := registry.Done()
	cancel()
	close(release)
	select {
	case sequence := <-delivered:
		if sequence != 1 {
			t.Fatalf("first delivered sequence = %d", sequence)
		}
	case <-time.After(time.Second):
		t.Fatal("canceled worker did not finish in-flight callback")
	}
	select {
	case <-done:
	case <-time.After(time.Second):
		t.Fatal("canceled worker did not exit")
	}
	if registry.Done() != nil || registry.Pending() != 1 {
		t.Fatalf("worker lifecycle after cancellation: done=%v pending=%d", registry.Done(), registry.Pending())
	}
	ctx, cancel = context.WithCancel(context.Background())
	defer cancel()
	if err := registry.Start(ctx); err != nil {
		t.Fatalf("restart worker with pending event: %v", err)
	}
	select {
	case sequence := <-delivered:
		if sequence != 2 {
			t.Fatalf("restarted worker delivered sequence = %d", sequence)
		}
	case <-time.After(time.Second):
		t.Fatal("restarted worker did not drain pending event")
	}
}
