package sytui

import (
	"bytes"
	"encoding/binary"
	"fmt"
)

// EncodeMutationBatch validates and encodes the bounded native mutation wire.
func EncodeMutationBatch(batch MutationBatch) ([]byte, error) {
	if batch.Revision.Major != ProtocolMajor || batch.Revision.Minor > ProtocolMinor {
		return nil, fmt.Errorf("%w: mutation protocol revision %d.%d", ErrInvalidNode, batch.Revision.Major, batch.Revision.Minor)
	}
	if len(batch.Operations) == 0 || len(batch.Operations) > NativeWireMaxRecords {
		return nil, fmt.Errorf("%w: mutation record count must be between 1 and %d", ErrInvalidNode, NativeWireMaxRecords)
	}
	commits := 0
	textBytes := 0
	mediaBytes := 0
	for index, operation := range batch.Operations {
		if operation.Kind == MutationTagCommit {
			commits++
			if index != len(batch.Operations)-1 || operation.Transaction == 0 {
				return nil, fmt.Errorf("%w: commit must be the final operation with a non-zero transaction", ErrInvalidNode)
			}
			continue
		}
		if err := validateMutation(batch.Revision, operation); err != nil {
			return nil, err
		}
		textBytes += len(operation.Text)
		switch operation.Kind {
		case MutationTagSetProperty, MutationTagSetStyle:
			value, ok := operation.Value.(PropertyValue)
			if ok {
				textBytes += len(operation.Name) + propertyValueTextBytes(value)
				mediaBytes += propertyValueMediaBytes(value)
			}
		case MutationTagRemoveProperty, MutationTagRemoveStyle:
			textBytes += len(operation.Name)
		case MutationTagSetStyleParameter:
			value, ok := operation.Value.(StyleParameterValue)
			if ok {
				textBytes += styleParameterValueTextBytes(value)
			}
		}
		if operation.Kind == MutationTagSetStyleClasses {
			textBytes += len(operation.StyleClasses)
		}
		if operation.Kind == MutationTagSetCustomPaint && operation.CustomPaint != nil {
			textBytes += customPaintTextBytes(*operation.CustomPaint)
		}
		if textBytes > NativeWireMaxTextBytes {
			return nil, fmt.Errorf("%w: mutation text exceeds %d bytes", ErrInvalidNode, NativeWireMaxTextBytes)
		}
		if mediaBytes > NativeWireMaxMediaBatchBytes {
			return nil, fmt.Errorf("%w: mutation media exceeds %d bytes", ErrInvalidNode, NativeWireMaxMediaBatchBytes)
		}
	}
	if commits != 1 {
		return nil, fmt.Errorf("%w: mutation batch must contain one final commit", ErrInvalidNode)
	}

	var encoded bytes.Buffer
	encoded.Grow(MutationHeaderBytes + len(batch.Operations)*25)
	encoded.WriteString(MutationMagic)
	putU16(&encoded, batch.Revision.Major)
	putU16(&encoded, batch.Revision.Minor)
	putU16(&encoded, uint16(len(batch.Operations)))
	for _, operation := range batch.Operations {
		encodeMutation(&encoded, operation)
	}
	if uint64(encoded.Len()) > MaxBatchBytes {
		return nil, invalidLimit(uint64(encoded.Len()), MaxBatchBytes)
	}
	return encoded.Bytes(), nil
}

// EncodeMutations is a convenience wrapper for the current protocol revision.
func EncodeMutations(operations []Mutation) ([]byte, error) {
	return EncodeMutationBatch(MutationBatch{Revision: NativeProtocolVersion, Operations: operations})
}

func propertyValueTextBytes(value PropertyValue) int {
	switch value.Kind {
	case PropertyValueText:
		return len(value.Text)
	default:
		return 0
	}
}

func propertyValueMediaBytes(value PropertyValue) int {
	if value.Kind == PropertyValueBytes {
		return len(value.Bytes)
	}
	return 0
}

func styleParameterValueTextBytes(value StyleParameterValue) int {
	switch value.Kind {
	case StyleParameterValueSemanticColor:
		if value.SemanticColor.Kind == StyleParameterSemanticColorToken {
			return len(value.SemanticColor.Token)
		}
	case StyleParameterValueText:
		return len(value.Text)
	case StyleParameterValueBytes:
		return len(value.Bytes)
	case StyleParameterValueEnum:
		return len(value.Enum)
	}
	return 0
}

func customPaintTextBytes(value CustomPaintNode) int {
	textBytes := len(value.ID)
	if value.Payload.Kind == PaintText {
		textBytes += len(value.Payload.Text)
	}
	textBytes += len(value.Semantics.Label)
	if value.Semantics.HasValue {
		textBytes += len(value.Semantics.Value)
	}
	if value.Semantics.HasDescription {
		textBytes += len(value.Semantics.Description)
	}
	if value.Fallback != nil && value.Fallback.Kind == PaintFallbackCell && value.Fallback.Cell != nil && value.Fallback.Cell.Kind == FallbackText {
		textBytes += len(value.Fallback.Cell.Text)
	}
	return textBytes
}

func putU16(buffer *bytes.Buffer, value uint16) {
	var encoded [2]byte
	binary.LittleEndian.PutUint16(encoded[:], value)
	_, _ = buffer.Write(encoded[:])
}

func putU32(buffer *bytes.Buffer, value uint32) {
	var encoded [4]byte
	binary.LittleEndian.PutUint32(encoded[:], value)
	_, _ = buffer.Write(encoded[:])
}

func putU64(buffer *bytes.Buffer, value uint64) {
	var encoded [8]byte
	binary.LittleEndian.PutUint64(encoded[:], value)
	_, _ = buffer.Write(encoded[:])
}

func putHandle(buffer *bytes.Buffer, handle Handle) {
	putU64(buffer, handle.Session)
	putU64(buffer, handle.Node)
	putU64(buffer, handle.Generation)
}

func putText(buffer *bytes.Buffer, value string) {
	putU32(buffer, uint32(len(value)))
	_, _ = buffer.WriteString(value)
}

func putCustomColor(buffer *bytes.Buffer, color CustomPaintColor) {
	_ = buffer.WriteByte(color.Red)
	_ = buffer.WriteByte(color.Green)
	_ = buffer.WriteByte(color.Blue)
	_ = buffer.WriteByte(color.Alpha)
}

func putCustomPoint(buffer *bytes.Buffer, point CustomPaintPoint) {
	putU32(buffer, uint32(point.X))
	putU32(buffer, uint32(point.Y))
}

func putCustomRect(buffer *bytes.Buffer, rect CustomPaintRect) {
	putU32(buffer, uint32(rect.X))
	putU32(buffer, uint32(rect.Y))
	putU32(buffer, rect.Width)
	putU32(buffer, rect.Height)
}

func encodeCustomPaint(buffer *bytes.Buffer, value CustomPaintNode) {
	putText(buffer, value.ID)
	putU16(buffer, value.Revision.Major)
	putU16(buffer, value.Revision.Minor)
	switch value.Payload.Kind {
	case PaintSolid:
		_ = buffer.WriteByte(0)
		putCustomColor(buffer, value.Payload.Color)
	case PaintText:
		_ = buffer.WriteByte(1)
		putText(buffer, value.Payload.Text)
	case PaintPath:
		_ = buffer.WriteByte(2)
		putU32(buffer, uint32(len(value.Payload.Commands)))
		for _, command := range value.Payload.Commands {
			switch command.Kind {
			case PathMoveTo:
				_ = buffer.WriteByte(0)
				putCustomPoint(buffer, command.Point)
			case PathLineTo:
				_ = buffer.WriteByte(1)
				putCustomPoint(buffer, command.Point)
			case PathQuadTo:
				_ = buffer.WriteByte(2)
				putCustomPoint(buffer, command.Control)
				putCustomPoint(buffer, command.To)
			case PathCubicTo:
				_ = buffer.WriteByte(3)
				putCustomPoint(buffer, command.ControlA)
				putCustomPoint(buffer, command.ControlB)
				putCustomPoint(buffer, command.To)
			case PathClose:
				_ = buffer.WriteByte(4)
			}
		}
		putCustomColor(buffer, value.Payload.Fill)
	}
	putCustomRect(buffer, value.Bounds)
	if value.Clip == nil {
		_ = buffer.WriteByte(OptionAbsent)
	} else {
		_ = buffer.WriteByte(OptionPresent)
		putCustomRect(buffer, *value.Clip)
	}
	putCustomRect(buffer, value.Damage)
	encodeCustomPaintSemantics(buffer, value.Semantics)
	if value.Fallback == nil {
		_ = buffer.WriteByte(0)
	} else if value.Fallback.Kind == PaintFallbackUnsupported {
		_ = buffer.WriteByte(2)
		_ = buffer.WriteByte(0)
	} else {
		_ = buffer.WriteByte(1)
		if value.Fallback.Cell.Kind == FallbackSolid {
			_ = buffer.WriteByte(0)
			putCustomColor(buffer, value.Fallback.Cell.Color)
		} else {
			_ = buffer.WriteByte(1)
			putText(buffer, value.Fallback.Cell.Text)
			putCustomColor(buffer, value.Fallback.Cell.Foreground)
			putCustomColor(buffer, value.Fallback.Cell.Background)
		}
	}
}

func encodeMutation(buffer *bytes.Buffer, operation Mutation) {
	buffer.WriteByte(byte(operation.Kind))
	switch operation.Kind {
	case MutationTagCreateRoot, MutationTagDelete:
		putHandle(buffer, operation.Handle)
	case MutationTagCreateView:
		putHandle(buffer, operation.Handle)
		putHandle(buffer, operation.Parent)
	case MutationTagCreateText:
		putHandle(buffer, operation.Handle)
		putHandle(buffer, operation.Parent)
		putText(buffer, operation.Text)
	case MutationTagSetText:
		putHandle(buffer, operation.Handle)
		putText(buffer, operation.Text)
	case MutationTagAppend, MutationTagRemove:
		putHandle(buffer, operation.Parent)
		putHandle(buffer, operation.Child)
	case MutationTagCallback:
		putHandle(buffer, operation.Handle)
		putU64(buffer, operation.Token)
	case MutationTagInsertBefore:
		putHandle(buffer, operation.Parent)
		putHandle(buffer, operation.Child)
		putHandle(buffer, operation.Before)
	case MutationTagSetProperty, MutationTagSetStyle:
		putHandle(buffer, operation.Handle)
		putText(buffer, operation.Name)
		putPropertyValue(buffer, operation.Value.(PropertyValue))
	case MutationTagRemoveProperty, MutationTagRemoveStyle:
		putHandle(buffer, operation.Handle)
		putText(buffer, operation.Name)
	case MutationTagInsertText:
		putHandle(buffer, operation.Handle)
		putU32(buffer, operation.Offset)
		putText(buffer, operation.Text)
	case MutationTagDeleteText:
		putHandle(buffer, operation.Handle)
		putU32(buffer, operation.Offset)
		putU32(buffer, operation.Length)
	case MutationTagSetStyleParameter:
		putStyleParameterID(buffer, operation.Parameter)
		putStyleParameterValue(buffer, operation.Value.(StyleParameterValue))
	case MutationTagSetStyleClasses:
		putHandle(buffer, operation.Handle)
		putText(buffer, operation.StyleClasses)
	case MutationTagSetCustomPaint:
		putHandle(buffer, operation.Handle)
		if operation.CustomPaint == nil {
			buffer.WriteByte(OptionAbsent)
			break
		}
		buffer.WriteByte(OptionPresent)
		encodeCustomPaint(buffer, *operation.CustomPaint)
	case MutationTagCommit:
		putU64(buffer, operation.Transaction)
	}
}

func putPropertyValue(buffer *bytes.Buffer, value PropertyValue) {
	_ = buffer.WriteByte(byte(value.Kind))
	switch value.Kind {
	case PropertyValueBool:
		if value.Bool {
			_ = buffer.WriteByte(1)
		} else {
			_ = buffer.WriteByte(0)
		}
	case PropertyValueInteger:
		putU64(buffer, uint64(value.Integer))
	case PropertyValueText:
		putText(buffer, value.Text)
	case PropertyValueGradient:
		putStyleGradient(buffer, value.Gradient)
	case PropertyValueShadow:
		putStyleShadow(buffer, value.Shadow)
	case PropertyValueBytes:
		putU32(buffer, uint32(len(value.Bytes)))
		_, _ = buffer.Write(value.Bytes)
	}
}

func putStyleParameterID(buffer *bytes.Buffer, parameter StyleParameterID) {
	putU64(buffer, parameter.Program)
	putU64(buffer, parameter.SlotOwner)
	putU32(buffer, parameter.SlotGeneration)
	putU32(buffer, parameter.SlotIndex)
}

func putStyleParameterValue(buffer *bytes.Buffer, value StyleParameterValue) {
	_ = buffer.WriteByte(byte(value.Kind))
	switch value.Kind {
	case StyleParameterValueBool:
		if value.Bool {
			_ = buffer.WriteByte(1)
		} else {
			_ = buffer.WriteByte(0)
		}
	case StyleParameterValueInteger:
		putU64(buffer, uint64(value.Integer))
	case StyleParameterValueFixedPoint:
		putU64(buffer, uint64(value.Raw))
		_ = buffer.WriteByte(value.Scale)
	case StyleParameterValueFraction:
		putU64(buffer, uint64(value.Numerator))
		putU64(buffer, value.Denominator)
	case StyleParameterValueLength:
		_ = buffer.WriteByte(byte(value.Length.Kind))
		switch value.Length.Kind {
		case StyleParameterLengthFixed, StyleParameterLengthPercent:
			putU32(buffer, value.Length.Value)
		case StyleParameterLengthFlex:
			putU32(buffer, value.Length.Grow)
			putU32(buffer, value.Length.Shrink)
		}
	case StyleParameterValueColor:
		_ = buffer.WriteByte(value.Red)
		_ = buffer.WriteByte(value.Green)
		_ = buffer.WriteByte(value.Blue)
		_ = buffer.WriteByte(value.Alpha)
	case StyleParameterValueSemanticColor:
		_ = buffer.WriteByte(byte(value.SemanticColor.Kind))
		if value.SemanticColor.Kind == StyleParameterSemanticColorToken {
			putText(buffer, value.SemanticColor.Token)
		} else if value.SemanticColor.Kind == StyleParameterSemanticColorANSI16 || value.SemanticColor.Kind == StyleParameterSemanticColorANSI256 {
			_ = buffer.WriteByte(value.SemanticColor.Index)
		}
	case StyleParameterValueText:
		putText(buffer, value.Text)
	case StyleParameterValueBytes:
		putU32(buffer, uint32(len(value.Bytes)))
		_, _ = buffer.Write(value.Bytes)
	case StyleParameterValueEnum:
		putText(buffer, value.Enum)
	}
}
