package sytui

import (
	"errors"
	"fmt"
)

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

func dispatchLimit(values []int, defaultLimit int) (int, error) {
	if len(values) > 1 {
		return 0, fmt.Errorf("%w: one dispatch limit is allowed", ErrInvalidLimit)
	}
	if len(values) == 0 || values[0] == 0 {
		return defaultLimit, nil
	}
	if values[0] < 0 || values[0] > MaxPendingCallbacks {
		return 0, fmt.Errorf("%w: dispatch limit must be between 1 and %d", ErrInvalidLimit, MaxPendingCallbacks)
	}
	return values[0], nil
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
