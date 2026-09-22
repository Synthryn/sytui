package sytui

import "fmt"

func sessionDimensions(dimensions []uint16) (uint16, uint16, error) {
	switch len(dimensions) {
	case 0:
		return 80, 24, nil
	case 2:
		if dimensions[0] == 0 || dimensions[1] == 0 {
			return 0, 0, &Error{Code: StatusInvalidArgument}
		}
		return dimensions[0], dimensions[1], nil
	default:
		return 0, 0, invalidLimit(uint64(len(dimensions)), 2)
	}
}

func modifierBits(modifiers []string) (uint16, error) {
	var bits uint16
	for _, modifier := range modifiers {
		var bit uint16
		switch modifier {
		case "shift":
			bit = 1
		case "alt":
			bit = 2
		case "control", "ctrl":
			bit = 4
		case "meta":
			bit = 8
		case "super":
			bit = ModifierSuper
		case "hyper":
			bit = ModifierHyper
		default:
			return 0, fmt.Errorf("sytui: unsupported modifier %q", modifier)
		}
		if bits&bit != 0 {
			return 0, fmt.Errorf("sytui: duplicate modifier %q", modifier)
		}
		bits |= bit
	}
	return bits, nil
}

func optionalUint32Limit(values []uint32) (uint32, error) {
	if len(values) > 1 {
		return 0, invalidLimit(uint64(len(values)), 1)
	}
	if len(values) == 0 {
		return ^uint32(0), nil
	}
	return values[0], nil
}

func optionalUint64Limit(values []uint64) (uint64, error) {
	if len(values) > 1 {
		return 0, invalidLimit(uint64(len(values)), 1)
	}
	if len(values) == 0 {
		return uint64(maxInt()), nil
	}
	return values[0], nil
}

func maxInt() int {
	return int(^uint(0) >> 1)
}
