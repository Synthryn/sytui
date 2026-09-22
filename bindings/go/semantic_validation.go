package sytui

import "fmt"

func validateCustomSemantics(semantics CustomPaintSemantics) error {
	switch semantics.Role {
	case PaintGraphic, PaintSemanticText, PaintStatus, PaintImage:
	default:
		return fmt.Errorf("%w: custom-paint semantic role is invalid", ErrInvalidNode)
	}
	if err := validateCustomText(semantics.Label, 4_096, false); err != nil {
		return err
	}
	if semantics.HasValue {
		if err := validateCustomText(semantics.Value, 4_096, false); err != nil {
			return err
		}
	}
	if semantics.HasDescription {
		if err := validateCustomText(semantics.Description, 4_096, false); err != nil {
			return err
		}
	}
	if len(semantics.Label)+boolTextBytes(semantics.HasValue, semantics.Value)+boolTextBytes(semantics.HasDescription, semantics.Description) > 16_384 {
		return fmt.Errorf("%w: custom-paint semantics exceed their limit", ErrInvalidNode)
	}
	return nil
}

func boolTextBytes(present bool, value string) int {
	if !present {
		return 0
	}
	return len(value)
}
