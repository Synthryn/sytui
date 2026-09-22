package sytui

import (
	"context"
	"errors"
	"fmt"
)

// Callbacks returns the registry used for input event delivery.
func (r *Reconciler) Callbacks() *CallbackRegistry {
	if r == nil {
		return nil
	}
	return r.callbacks
}

// RegisterCallback binds a callback to a reconciler identity. The binding is
// retargeted only after its generation is acknowledged by the native session.
func (r *Reconciler) RegisterCallback(identity string, callback Callback) (*CallbackHandle, error) {
	if r == nil || r.disposed {
		return nil, ErrReconcilerClosed
	}
	if identity == "" {
		return nil, fmt.Errorf("%w: callback identity must not be empty", ErrInvalidNode)
	}
	if _, exists := r.callbackBindings[identity]; exists {
		return nil, fmt.Errorf("%w: callback identity %q is already registered", ErrInvalidNode, identity)
	}
	handle, err := r.callbacks.Register(callback)
	if err != nil {
		return nil, err
	}
	binding := &reconcilerCallback{identity: identity, handle: handle}
	r.callbackBindings[identity] = binding
	if record, exists := r.records[identity]; exists {
		target := targetForHandle(record.handle)
		if !handle.Retarget(target) {
			delete(r.callbackBindings, identity)
			_ = handle.Cancel()
			return nil, errors.New("sytui: callback target could not be bound")
		}
		binding.target = target
	}
	return handle, nil
}

// UnregisterCallback cancels and removes a reconciler callback binding.
func (r *Reconciler) UnregisterCallback(identity string) bool {
	if r == nil {
		return false
	}
	binding, exists := r.callbackBindings[identity]
	if !exists {
		return false
	}
	delete(r.callbackBindings, identity)
	return binding.handle.Cancel()
}

func targetForHandle(handle Handle) *Target {
	return &Target{Session: handle.Session, Node: handle.Node, Generation: handle.Generation}
}

func (r *Reconciler) syncCallbacks(records map[string]retainedNode) {
	for identity, binding := range r.callbackBindings {
		record, exists := records[identity]
		if !exists {
			_ = binding.handle.Cancel()
			delete(r.callbackBindings, identity)
			continue
		}
		target := targetForHandle(record.handle)
		if targetsEqual(binding.target, target) {
			continue
		}
		if !binding.handle.Retarget(target) {
			delete(r.callbackBindings, identity)
			continue
		}
		binding.target = target
	}
}

// EnqueueInput admits a semantic input event batch for registered callbacks.
func (r *Reconciler) EnqueueInput(encoded []byte) (DispatchReport, error) {
	if r == nil || r.disposed {
		return DispatchReport{}, ErrReconcilerClosed
	}
	return r.callbacks.EnqueueEvents(encoded)
}

// DispatchInput admits and synchronously dispatches a semantic input batch.
func (r *Reconciler) DispatchInput(ctx context.Context, encoded []byte, maximum ...int) (DispatchReport, error) {
	if r == nil || r.disposed {
		return DispatchReport{}, ErrReconcilerClosed
	}
	return r.callbacks.DispatchEvents(ctx, encoded, maximum...)
}
