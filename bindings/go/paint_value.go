package sytui

import (
	"bytes"
	"fmt"
)

type StylePaintColorKind uint8

const (
	StylePaintDefault StylePaintColorKind = iota
	StylePaintANSI16
	StylePaintANSI256
	StylePaintRGBA
)

// StylePaintColor retains a resolved terminal identity until native rendering.
type StylePaintColor struct {
	Kind                    StylePaintColorKind
	Index                   uint8
	Red, Green, Blue, Alpha uint8
}

type StyleGradientStop struct {
	Position uint16
	Color    StylePaintColor
}

type StyleGradient struct{ Stops []StyleGradientStop }

type StyleShadow struct {
	OffsetX, OffsetY   int32
	BlurRadius, Spread uint32
	Color              StylePaintColor
}

func validateStylePaintColor(color StylePaintColor) error {
	switch color.Kind {
	case StylePaintDefault, StylePaintANSI256, StylePaintRGBA:
		return nil
	case StylePaintANSI16:
		if color.Index <= 15 {
			return nil
		}
	}
	return fmt.Errorf("%w: resolved paint color is invalid", ErrInvalidNode)
}

func validateStyleGradient(value *StyleGradient) error {
	if value == nil {
		return nil
	}
	if len(value.Stops) < 1 || len(value.Stops) > 256 {
		return fmt.Errorf("%w: gradient requires 1..256 stops", ErrInvalidNode)
	}
	var previous uint16
	for _, stop := range value.Stops {
		if stop.Position < previous || stop.Position > 10000 {
			return fmt.Errorf("%w: gradient positions must be ordered in 0..10000", ErrInvalidNode)
		}
		if err := validateStylePaintColor(stop.Color); err != nil {
			return err
		}
		previous = stop.Position
	}
	return nil
}

func validateStyleShadow(value *StyleShadow) error {
	if value == nil {
		return nil
	}
	if value.OffsetX < -32768 || value.OffsetX > 32768 || value.OffsetY < -32768 || value.OffsetY > 32768 || value.BlurRadius > 32768 || value.Spread > 32768 {
		return fmt.Errorf("%w: shadow geometry exceeds style bounds", ErrInvalidNode)
	}
	return validateStylePaintColor(value.Color)
}

func putStylePaintColor(buffer *bytes.Buffer, color StylePaintColor) {
	_ = buffer.WriteByte(byte(color.Kind))
	switch color.Kind {
	case StylePaintANSI16, StylePaintANSI256:
		_ = buffer.WriteByte(color.Index)
	case StylePaintRGBA:
		_ = buffer.WriteByte(color.Red)
		_ = buffer.WriteByte(color.Green)
		_ = buffer.WriteByte(color.Blue)
		_ = buffer.WriteByte(color.Alpha)
	}
}

func putStyleGradient(buffer *bytes.Buffer, value *StyleGradient) {
	if value == nil {
		_ = buffer.WriteByte(0)
		return
	}
	_ = buffer.WriteByte(1)
	putU16(buffer, uint16(len(value.Stops)))
	for _, stop := range value.Stops {
		putU16(buffer, stop.Position)
		putStylePaintColor(buffer, stop.Color)
	}
}

func putStyleShadow(buffer *bytes.Buffer, value *StyleShadow) {
	if value == nil {
		_ = buffer.WriteByte(0)
		return
	}
	_ = buffer.WriteByte(1)
	putU32(buffer, uint32(value.OffsetX))
	putU32(buffer, uint32(value.OffsetY))
	putU32(buffer, value.BlurRadius)
	putU32(buffer, value.Spread)
	putStylePaintColor(buffer, value.Color)
}

func clonePropertyValue(value PropertyValue) PropertyValue {
	copyValue := value
	if value.Kind == PropertyValueBytes {
		copyValue.Bytes = append([]byte(nil), value.Bytes...)
	}
	if value.Kind == PropertyValueGradient && value.Gradient != nil {
		copyValue.Gradient = &StyleGradient{Stops: append([]StyleGradientStop(nil), value.Gradient.Stops...)}
	}
	if value.Kind == PropertyValueShadow && value.Shadow != nil {
		shadow := *value.Shadow
		copyValue.Shadow = &shadow
	}
	return copyValue
}
