package sytui

import "bytes"

func encodeCustomPaintSemantics(buffer *bytes.Buffer, semantics CustomPaintSemantics) {
	_ = buffer.WriteByte(customSemanticRoleTag(semantics.Role))
	putText(buffer, semantics.Label)
	if semantics.HasValue {
		_ = buffer.WriteByte(OptionPresent)
		putText(buffer, semantics.Value)
	} else {
		_ = buffer.WriteByte(OptionAbsent)
	}
	if semantics.HasDescription {
		_ = buffer.WriteByte(OptionPresent)
		putText(buffer, semantics.Description)
	} else {
		_ = buffer.WriteByte(OptionAbsent)
	}
}

func customSemanticRoleTag(role CustomPaintSemanticRole) byte {
	switch role {
	case PaintGraphic:
		return 0
	case PaintSemanticText:
		return 1
	case PaintStatus:
		return 2
	default:
		return 3
	}
}
