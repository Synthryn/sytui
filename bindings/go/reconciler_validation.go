package sytui

import (
	"fmt"
	"strings"
	"unicode"
	"unicode/utf8"
)

func validateMutation(revision Version, operation Mutation) error {
	switch operation.Kind {
	case MutationTagCreateRoot, MutationTagDelete:
		return validateHandle(operation.Handle)
	case MutationTagCreateView:
		if err := validateHandle(operation.Handle); err != nil {
			return err
		}
		return validateHandle(operation.Parent)
	case MutationTagCreateText:
		if err := validateHandle(operation.Handle); err != nil {
			return err
		}
		if err := validateHandle(operation.Parent); err != nil {
			return err
		}
		return validateText(operation.Text)
	case MutationTagSetText:
		if err := validateHandle(operation.Handle); err != nil {
			return err
		}
		return validateText(operation.Text)
	case MutationTagSetStyleClasses:
		if revision.Minor < 3 {
			return fmt.Errorf("%w: set-style-classes requires mutation protocol revision 0.3 or newer", ErrInvalidNode)
		}
		if err := validateHandle(operation.Handle); err != nil {
			return err
		}
		return validateText(operation.StyleClasses)
	case MutationTagAppend, MutationTagRemove:
		if err := validateHandle(operation.Parent); err != nil {
			return err
		}
		return validateHandle(operation.Child)
	case MutationTagCallback:
		if err := validateHandle(operation.Handle); err != nil {
			return err
		}
		if operation.Token == 0 {
			return fmt.Errorf("%w: callback token must be non-zero", ErrInvalidNode)
		}
		return nil
	case MutationTagInsertBefore:
		if err := validateHandle(operation.Parent); err != nil {
			return err
		}
		if err := validateHandle(operation.Child); err != nil {
			return err
		}
		return validateHandle(operation.Before)
	case MutationTagSetProperty, MutationTagSetStyle:
		if err := validateHandle(operation.Handle); err != nil {
			return err
		}
		if err := validateMutationName(operation.Name); err != nil {
			return err
		}
		value, ok := operation.Value.(PropertyValue)
		if !ok {
			return fmt.Errorf("%w: property and style values must use PropertyValue", ErrInvalidNode)
		}
		if value.Kind == PropertyValueGradient || value.Kind == PropertyValueShadow {
			if operation.Kind != MutationTagSetStyle || revision.Minor < 6 {
				return fmt.Errorf("%w: rich paint requires set-style at mutation revision 0.6", ErrInvalidNode)
			}
		}
		return validatePropertyValue(value)
	case MutationTagRemoveProperty, MutationTagRemoveStyle:
		if err := validateHandle(operation.Handle); err != nil {
			return err
		}
		return validateMutationName(operation.Name)
	case MutationTagInsertText:
		if err := validateHandle(operation.Handle); err != nil {
			return err
		}
		if operation.Text == "" {
			return fmt.Errorf("%w: inserted text must not be empty", ErrInvalidNode)
		}
		return validateText(operation.Text)
	case MutationTagDeleteText:
		if err := validateHandle(operation.Handle); err != nil {
			return err
		}
		if operation.Length == 0 {
			return fmt.Errorf("%w: deleted text length must be non-zero", ErrInvalidNode)
		}
		return nil
	case MutationTagSetStyleParameter:
		if revision.Minor < 2 {
			return fmt.Errorf("%w: set-style-parameter requires mutation protocol revision 0.2 or newer", ErrInvalidNode)
		}
		if err := validateStyleParameterID(operation.Parameter); err != nil {
			return err
		}
		value, ok := operation.Value.(StyleParameterValue)
		if !ok {
			return fmt.Errorf("%w: style parameter values must use StyleParameterValue", ErrInvalidNode)
		}
		if value.Kind == StyleParameterValueSemanticColor && (value.SemanticColor.Kind == StyleParameterSemanticColorANSI16 || value.SemanticColor.Kind == StyleParameterSemanticColorANSI256) && revision.Minor < 6 {
			return fmt.Errorf("%w: palette parameters require mutation revision 0.6", ErrInvalidNode)
		}
		return validateStyleParameterValue(value)
	case MutationTagSetCustomPaint:
		if revision.Minor < 4 {
			return fmt.Errorf("%w: set-custom-paint requires mutation protocol revision 0.4 or newer", ErrInvalidNode)
		}
		if err := validateHandle(operation.Handle); err != nil {
			return err
		}
		if operation.CustomPaint == nil {
			return nil
		}
		return validateCustomPaint(*operation.CustomPaint)
	default:
		return fmt.Errorf("%w: unknown mutation tag %d", ErrInvalidNode, operation.Kind)
	}
}

func validateMutationName(value string) error {
	if value == "" {
		return fmt.Errorf("%w: mutation name must not be empty", ErrInvalidNode)
	}
	return validateText(value)
}

func validatePropertyValue(value PropertyValue) error {
	switch value.Kind {
	case PropertyValueBool, PropertyValueInteger:
		return nil
	case PropertyValueText:
		return validateText(value.Text)
	case PropertyValueBytes:
		if len(value.Bytes) > NativeWireMaxMediaBytes {
			return fmt.Errorf("%w: property bytes exceed %d bytes", ErrInvalidNode, NativeWireMaxMediaBytes)
		}
		return nil
	case PropertyValueGradient:
		return validateStyleGradient(value.Gradient)
	case PropertyValueShadow:
		return validateStyleShadow(value.Shadow)
	default:
		return fmt.Errorf("%w: property value kind %d is invalid", ErrInvalidNode, value.Kind)
	}
}

func validateNodeValues(values map[string]PropertyValue) error {
	for name, value := range values {
		if err := validateMutationName(name); err != nil {
			return err
		}
		if err := validatePropertyValue(value); err != nil {
			return err
		}
	}
	return nil
}

func validateStyleParameterID(parameter StyleParameterID) error {
	if parameter.Program == 0 || parameter.SlotOwner == 0 {
		return fmt.Errorf("%w: style parameter program and slot owner must be non-zero", ErrInvalidNode)
	}
	if parameter.SlotIndex >= maxStyleParameterSlots {
		return fmt.Errorf("%w: style parameter slot index must be less than %d", ErrInvalidNode, maxStyleParameterSlots)
	}
	return nil
}

func validateStyleParameterValue(value StyleParameterValue) error {
	switch value.Kind {
	case StyleParameterValueBool, StyleParameterValueInteger:
		return nil
	case StyleParameterValueFixedPoint:
		return nil
	case StyleParameterValueFraction:
		if value.Denominator == 0 {
			return fmt.Errorf("%w: style parameter fraction denominator must be non-zero", ErrInvalidNode)
		}
		return nil
	case StyleParameterValueLength:
		switch value.Length.Kind {
		case StyleParameterLengthAuto:
			return nil
		case StyleParameterLengthFixed:
			if value.Length.Value > maxStyleParameterDimension {
				return fmt.Errorf("%w: style parameter fixed length exceeds %d", ErrInvalidNode, maxStyleParameterDimension)
			}
		case StyleParameterLengthPercent:
			if value.Length.Value > maxStyleParameterPercent {
				return fmt.Errorf("%w: style parameter percentage exceeds %d", ErrInvalidNode, maxStyleParameterPercent)
			}
		case StyleParameterLengthFlex:
			if value.Length.Grow > maxStyleParameterFlexWeight || value.Length.Shrink > maxStyleParameterFlexWeight {
				return fmt.Errorf("%w: style parameter flex weight exceeds %d", ErrInvalidNode, maxStyleParameterFlexWeight)
			}
		default:
			return fmt.Errorf("%w: style parameter length kind %d is invalid", ErrInvalidNode, value.Length.Kind)
		}
		return nil
	case StyleParameterValueColor:
		return nil
	case StyleParameterValueSemanticColor:
		switch value.SemanticColor.Kind {
		case StyleParameterSemanticColorANSI16:
			if value.SemanticColor.Index > 15 {
				return fmt.Errorf("%w: ANSI16 parameter index exceeds 15", ErrInvalidNode)
			}
			return nil
		case StyleParameterSemanticColorANSI256:
			return nil
		case StyleParameterSemanticColorDefault:
			return nil
		case StyleParameterSemanticColorToken:
			if value.SemanticColor.Token == "" {
				return fmt.Errorf("%w: style parameter semantic-color token must not be empty", ErrInvalidNode)
			}
			return validateStyleParameterText(value.SemanticColor.Token)
		default:
			return fmt.Errorf("%w: style parameter semantic-color kind %d is invalid", ErrInvalidNode, value.SemanticColor.Kind)
		}
	case StyleParameterValueText:
		return validateStyleParameterText(value.Text)
	case StyleParameterValueBytes:
		if len(value.Bytes) > maxStyleParameterValueBytes {
			return fmt.Errorf("%w: style parameter bytes exceed %d bytes", ErrInvalidNode, maxStyleParameterValueBytes)
		}
		return nil
	case StyleParameterValueEnum:
		if value.Enum == "" {
			return fmt.Errorf("%w: style parameter enum must not be empty", ErrInvalidNode)
		}
		return validateStyleParameterText(value.Enum)
	default:
		return fmt.Errorf("%w: style parameter value kind %d is invalid", ErrInvalidNode, value.Kind)
	}
}

func validateStyleParameterText(value string) error {
	if len(value) > maxStyleParameterValueBytes {
		return fmt.Errorf("%w: style parameter text exceeds %d bytes", ErrInvalidNode, maxStyleParameterValueBytes)
	}
	if !utf8.ValidString(value) {
		return fmt.Errorf("%w: style parameter text must be valid UTF-8", ErrInvalidNode)
	}
	return nil
}

func validateHandle(handle Handle) error {
	if handle.Session == 0 || handle.Node == 0 || handle.Generation == 0 {
		return fmt.Errorf("%w: handles must contain non-zero uint64 values", ErrInvalidNode)
	}
	return nil
}

func validateText(value string) error {
	if len(value) > NativeWireMaxTextBytes {
		return fmt.Errorf("%w: text exceeds %d bytes", ErrInvalidNode, NativeWireMaxTextBytes)
	}
	if !utf8.ValidString(value) {
		return fmt.Errorf("%w: text must be valid UTF-8", ErrInvalidNode)
	}
	return nil
}

func validateCustomPaint(value CustomPaintNode) error {
	if value.ID == "" || len(value.ID) > 128 || !validCustomPaintID(value.ID) {
		return fmt.Errorf("%w: custom-paint ID is invalid", ErrInvalidNode)
	}
	if value.Revision.Major != 0 || value.Revision.Minor > 1 {
		return fmt.Errorf("%w: custom-paint revision is unsupported", ErrInvalidNode)
	}
	if err := validateCustomRect(value.Bounds); err != nil {
		return err
	}
	if value.Clip != nil {
		if err := validateCustomRect(*value.Clip); err != nil {
			return err
		}
	}
	if err := validateCustomRect(value.Damage); err != nil {
		return err
	}
	if err := validateCustomPayload(value.Payload, value.Bounds); err != nil {
		return err
	}
	if err := validateCustomSemantics(value.Semantics); err != nil {
		return err
	}
	if value.Fallback == nil {
		return fmt.Errorf("%w: custom-paint fallback is required", ErrInvalidNode)
	}
	if err := validateCustomFallback(*value.Fallback); err != nil {
		return err
	}
	visible := value.Bounds
	if value.Clip != nil {
		var ok bool
		visible, ok = intersectCustomRect(value.Bounds, *value.Clip)
		if !ok {
			return nil
		}
	}
	if !containsCustomRect(value.Damage, visible) {
		return fmt.Errorf("%w: custom-paint damage does not contain visible bounds", ErrInvalidNode)
	}
	return nil
}

func validCustomPaintID(value string) bool {
	for _, character := range value {
		if (character >= 'a' && character <= 'z') || (character >= 'A' && character <= 'Z') ||
			(character >= '0' && character <= '9') || strings.ContainsRune("._:/-", character) {
			continue
		}
		return false
	}
	return true
}

func validateCustomRect(rect CustomPaintRect) error {
	if rect.Width == 0 || rect.Height == 0 || rect.Width > 32_768 || rect.Height > 32_768 {
		return fmt.Errorf("%w: custom-paint rectangle is outside bounds", ErrInvalidNode)
	}
	if absInt64(int64(rect.X)) > 32_768 || absInt64(int64(rect.Y)) > 32_768 ||
		absInt64(int64(rect.X)+int64(rect.Width)) > 32_768 || absInt64(int64(rect.Y)+int64(rect.Height)) > 32_768 {
		return fmt.Errorf("%w: custom-paint rectangle is outside bounds", ErrInvalidNode)
	}
	return nil
}

func absInt64(value int64) int64 {
	if value < 0 {
		return -value
	}
	return value
}

func validateCustomPayload(payload CustomPaintPayload, bounds CustomPaintRect) error {
	switch payload.Kind {
	case PaintSolid:
		return nil
	case PaintText:
		return validateCustomText(payload.Text, 4_096, false)
	case PaintPath:
		if len(payload.Commands) == 0 || len(payload.Commands) > 4_096 {
			return fmt.Errorf("%w: custom-paint path command count is invalid", ErrInvalidNode)
		}
		hasCursor, hasSegment := false, false
		for _, command := range payload.Commands {
			points := []CustomPaintPoint{}
			switch command.Kind {
			case PathMoveTo:
				points = []CustomPaintPoint{command.Point}
				hasCursor = true
			case PathLineTo:
				if !hasCursor {
					return fmt.Errorf("%w: custom-paint line precedes move", ErrInvalidNode)
				}
				points = []CustomPaintPoint{command.Point}
				hasSegment = true
			case PathQuadTo:
				if !hasCursor {
					return fmt.Errorf("%w: custom-paint quad precedes move", ErrInvalidNode)
				}
				points = []CustomPaintPoint{command.Control, command.To}
				hasSegment = true
			case PathCubicTo:
				if !hasCursor {
					return fmt.Errorf("%w: custom-paint cubic precedes move", ErrInvalidNode)
				}
				points = []CustomPaintPoint{command.ControlA, command.ControlB, command.To}
				hasSegment = true
			case PathClose:
				if !hasCursor {
					return fmt.Errorf("%w: custom-paint close precedes move", ErrInvalidNode)
				}
				hasCursor = false
			default:
				return fmt.Errorf("%w: custom-paint path command is invalid", ErrInvalidNode)
			}
			for _, point := range points {
				if !pointInCustomRect(point, bounds) {
					return fmt.Errorf("%w: custom-paint path point is outside bounds", ErrInvalidNode)
				}
			}
		}
		if !hasSegment {
			return fmt.Errorf("%w: custom-paint path has no drawable segment", ErrInvalidNode)
		}
		return nil
	default:
		return fmt.Errorf("%w: custom-paint payload kind is invalid", ErrInvalidNode)
	}
}

func validateCustomText(value string, maximum int, allowEmpty bool) error {
	if !utf8.ValidString(value) || (!allowEmpty && value == "") || len(value) > maximum {
		return fmt.Errorf("%w: custom-paint text is invalid", ErrInvalidNode)
	}
	for _, character := range value {
		if unicode.IsControl(character) {
			return fmt.Errorf("%w: custom-paint text contains a control character", ErrInvalidNode)
		}
	}
	return nil
}

func validateCustomFallback(fallback CustomPaintFallback) error {
	switch fallback.Kind {
	case PaintFallbackUnsupported:
		if fallback.Capability != "kitty" {
			return fmt.Errorf("%w: custom-paint capability is invalid", ErrInvalidNode)
		}
		return nil
	case PaintFallbackCell:
		if fallback.Cell == nil {
			return fmt.Errorf("%w: custom-paint cell fallback is missing", ErrInvalidNode)
		}
		switch fallback.Cell.Kind {
		case FallbackSolid:
			return nil
		case FallbackText:
			return validateCustomText(fallback.Cell.Text, 4_096, false)
		default:
			return fmt.Errorf("%w: custom-paint cell fallback kind is invalid", ErrInvalidNode)
		}
	default:
		return fmt.Errorf("%w: custom-paint fallback kind is invalid", ErrInvalidNode)
	}
}

func pointInCustomRect(point CustomPaintPoint, rect CustomPaintRect) bool {
	return int64(point.X) >= int64(rect.X) && int64(point.X) <= int64(rect.X)+int64(rect.Width) &&
		int64(point.Y) >= int64(rect.Y) && int64(point.Y) <= int64(rect.Y)+int64(rect.Height)
}

func intersectCustomRect(left, right CustomPaintRect) (CustomPaintRect, bool) {
	x, y := maxInt32(left.X, right.X), maxInt32(left.Y, right.Y)
	endX, endY := minInt64(int64(left.X)+int64(left.Width), int64(right.X)+int64(right.Width)), minInt64(int64(left.Y)+int64(left.Height), int64(right.Y)+int64(right.Height))
	if int64(x) >= endX || int64(y) >= endY {
		return CustomPaintRect{}, false
	}
	return CustomPaintRect{X: x, Y: y, Width: uint32(endX - int64(x)), Height: uint32(endY - int64(y))}, true
}

func containsCustomRect(outer, inner CustomPaintRect) bool {
	return int64(outer.X) <= int64(inner.X) && int64(outer.Y) <= int64(inner.Y) &&
		int64(outer.X)+int64(outer.Width) >= int64(inner.X)+int64(inner.Width) &&
		int64(outer.Y)+int64(outer.Height) >= int64(inner.Y)+int64(inner.Height)
}

func maxInt32(left, right int32) int32 {
	if left > right {
		return left
	}
	return right
}

func minInt64(left, right int64) int64 {
	if left < right {
		return left
	}
	return right
}
