//! Canonical binary codecs for bundle metadata and typed values.

use super::io::{Reader, Writer};
use super::model::registry_error;
use super::validation::{bounded_count, map_provenance_error, validate_span};
use super::{
    ByteSpan, MAX_CLASS_NAME_LENGTH, MAX_STYLE_BUNDLE_SOURCE_BYTES, MAX_STYLE_ENUM_VALUES,
    MAX_STYLE_INITIAL_VALUE_BYTES, MAX_STYLE_PARAMETER_NAME_BYTES, MAX_STYLE_THEME_BYTES_VALUE,
    MAX_STYLE_THEME_NAMESPACE_BYTES, MAX_STYLE_THEME_TOKEN_NAME_BYTES, MAX_STYLE_THEME_VALUE_BYTES,
    MAX_STYLE_VALUE_FUNCTION_ARGUMENTS, PaintColor, SourceDiagnosticKind, StyleBundleError,
    StyleBundleProgramId, StyleBundleTokenProvenance, StyleLength, StylePropertyId,
    StyleSemanticColor, StyleSourceContribution, StyleSourceProvenance, StyleSourceProvenanceMap,
    StyleSourceSite, StyleTokenReference, StyleTokenValue, StyleValue, StyleValueKind,
    StyleValueSlotExpression, StyleValueType,
};

pub(super) fn write_provenance(
    writer: &mut Writer,
    entry: &StyleSourceProvenance,
) -> Result<(), StyleBundleError> {
    writer.u32(entry.program_id().get());
    match entry.site() {
        StyleSourceSite::File { file, span } => {
            writer.u8(0);
            writer.string(file)?;
            write_span(writer, *span)?;
        }
        StyleSourceSite::Synthetic { identity } => {
            writer.u8(1);
            writer.string(identity)?;
        }
    }
    write_optional_span(writer, entry.token_span())?;
    write_optional_span(writer, entry.body_span())?;
    write_optional_string(writer, entry.token_text())?;
    writer.u32(entry.property().get());
    writer.u8(u8::from(!entry.is_winner()));
    Ok(())
}

pub(super) fn read_provenance(
    reader: &mut Reader<'_>,
    count: usize,
) -> Result<StyleSourceProvenanceMap, StyleBundleError> {
    let mut map = StyleSourceProvenanceMap::new();
    for _ in 0..count {
        let program = StyleBundleProgramId::new(reader.u32()?).ok_or_else(|| {
            StyleBundleError::invalid_encoding("provenance program ID is invalid")
        })?;
        let site = match reader.u8()? {
            0 => StyleSourceSite::file(
                reader.string(crate::DEFAULT_MAX_PATH_BYTES)?,
                read_span(reader, MAX_STYLE_BUNDLE_SOURCE_BYTES)?,
            )
            .map_err(|error| map_provenance_error(error.kind(), error.to_string()))?,
            1 => StyleSourceSite::synthetic(reader.string(crate::MAX_STYLE_PROVENANCE_ID_BYTES)?)
                .map_err(|error| map_provenance_error(error.kind(), error.to_string()))?,
            _ => return Err(StyleBundleError::invalid_encoding("unknown provenance site tag")),
        };
        let token = read_optional_span(reader, MAX_STYLE_BUNDLE_SOURCE_BYTES)?;
        let body = read_optional_span(reader, MAX_STYLE_BUNDLE_SOURCE_BYTES)?;
        let token_text = read_optional_string(reader, crate::MAX_STYLE_BUNDLE_STRING_BYTES)?;
        let property =
            StylePropertyId::new(reader.u32()?).map_err(|error| registry_error(&error))?;
        let contribution = match reader.u8()? {
            0 => StyleSourceContribution::Winner,
            1 => StyleSourceContribution::Overridden,
            _ => return Err(StyleBundleError::invalid_encoding("unknown provenance contribution")),
        };
        let entry = StyleSourceProvenance::from_encoded(
            program,
            site,
            token,
            body,
            token_text,
            property,
            contribution,
        )
        .map_err(|error| map_provenance_error(error.kind(), error.to_string()))?;
        map.push(entry).map_err(|error| map_provenance_error(error.kind(), error.to_string()))?;
    }
    Ok(map)
}

pub(super) fn write_token_provenance(
    writer: &mut Writer,
    provenance: &StyleBundleTokenProvenance,
) -> Result<(), StyleBundleError> {
    write_span(writer, provenance.token)?;
    write_span(writer, provenance.body)?;
    writer.u32(
        u32::try_from(provenance.prefixes.len())
            .map_err(|_| StyleBundleError::overflow("prefix count overflowed"))?,
    );
    for prefix in &provenance.prefixes {
        write_span(writer, *prefix)?;
    }
    Ok(())
}

pub(super) fn read_token_provenance(
    reader: &mut Reader<'_>,
) -> Result<StyleBundleTokenProvenance, StyleBundleError> {
    let token = read_span(reader, MAX_CLASS_NAME_LENGTH)?;
    let body = read_span(reader, MAX_CLASS_NAME_LENGTH)?;
    let count = bounded_count(reader.u32()?, crate::MAX_VARIANT_PREFIXES)?;
    let mut prefixes = Vec::with_capacity(count);
    for _ in 0..count {
        prefixes.push(read_span(reader, MAX_CLASS_NAME_LENGTH)?);
    }
    StyleBundleTokenProvenance::new(token, body, prefixes)
}

pub(super) fn write_span(writer: &mut Writer, span: ByteSpan) -> Result<(), StyleBundleError> {
    writer.u64(
        u64::try_from(span.start())
            .map_err(|_| StyleBundleError::overflow("span start overflowed"))?,
    );
    writer.u64(
        u64::try_from(span.end()).map_err(|_| StyleBundleError::overflow("span end overflowed"))?,
    );
    Ok(())
}

pub(super) fn read_span(
    reader: &mut Reader<'_>,
    maximum: usize,
) -> Result<ByteSpan, StyleBundleError> {
    let start = usize::try_from(reader.u64()?)
        .map_err(|_| StyleBundleError::invalid_encoding("span start is unrepresentable"))?;
    let end = usize::try_from(reader.u64()?)
        .map_err(|_| StyleBundleError::invalid_encoding("span end is unrepresentable"))?;
    let span = ByteSpan::new(start, end)
        .ok_or_else(|| StyleBundleError::invalid_encoding("span is reversed"))?;
    validate_span(span, maximum).map_err(StyleBundleError::invalid_provenance)?;
    Ok(span)
}

pub(super) fn write_optional_span(
    writer: &mut Writer,
    span: Option<ByteSpan>,
) -> Result<(), StyleBundleError> {
    writer.u8(u8::from(span.is_some()));
    if let Some(span) = span {
        write_span(writer, span)?;
    }
    Ok(())
}

pub(super) fn read_optional_span(
    reader: &mut Reader<'_>,
    maximum: usize,
) -> Result<Option<ByteSpan>, StyleBundleError> {
    match reader.u8()? {
        0 => Ok(None),
        1 => read_span(reader, maximum).map(Some),
        _ => Err(StyleBundleError::invalid_encoding("optional span tag is invalid")),
    }
}

pub(super) fn write_optional_string(
    writer: &mut Writer,
    value: Option<&str>,
) -> Result<(), StyleBundleError> {
    writer.u8(u8::from(value.is_some()));
    if let Some(value) = value {
        writer.string(value)?;
    }
    Ok(())
}

pub(super) fn read_optional_string(
    reader: &mut Reader<'_>,
    maximum: usize,
) -> Result<Option<String>, StyleBundleError> {
    match reader.u8()? {
        0 => Ok(None),
        1 => reader.string(maximum).map(Some),
        _ => Err(StyleBundleError::invalid_encoding("optional string tag is invalid")),
    }
}

pub(super) fn write_expression(
    writer: &mut Writer,
    expression: &StyleValueSlotExpression,
) -> Result<(), StyleBundleError> {
    match expression {
        StyleValueSlotExpression::Variable(reference) => {
            writer.u8(0);
            writer.string(reference.namespace())?;
            writer.string(reference.name())?;
        }
        StyleValueSlotExpression::Function { name, arguments } => {
            writer.u8(1);
            writer.string(name)?;
            writer.u32(
                u32::try_from(arguments.len()).map_err(|_| {
                    StyleBundleError::overflow("function argument count overflowed")
                })?,
            );
            for argument in arguments {
                writer.string(argument)?;
            }
        }
    }
    Ok(())
}

pub(super) fn read_expression(
    reader: &mut Reader<'_>,
) -> Result<StyleValueSlotExpression, StyleBundleError> {
    match reader.u8()? {
        0 => {
            let namespace = reader.string(MAX_STYLE_THEME_NAMESPACE_BYTES)?;
            let name = reader.string(MAX_STYLE_PARAMETER_NAME_BYTES)?;
            let reference = StyleTokenReference::new(namespace, name)
                .map_err(|error| StyleBundleError::invalid_encoding(error.to_string()))?;
            Ok(StyleValueSlotExpression::Variable(reference))
        }
        1 => {
            let name = reader.string(crate::MAX_UTILITY_LENGTH)?;
            let count = bounded_count(reader.u32()?, MAX_STYLE_VALUE_FUNCTION_ARGUMENTS)?;
            let mut arguments = Vec::with_capacity(count);
            for _ in 0..count {
                arguments.push(reader.string(crate::MAX_UTILITY_LENGTH)?);
            }
            Ok(StyleValueSlotExpression::Function { name, arguments })
        }
        _ => Err(StyleBundleError::invalid_encoding("unknown style expression tag")),
    }
}

pub(super) fn write_value_type(
    writer: &mut Writer,
    value_type: &StyleValueType,
) -> Result<(), StyleBundleError> {
    writer.u8(match value_type.kind() {
        StyleValueKind::Boolean => 0,
        StyleValueKind::Integer => 1,
        StyleValueKind::FixedPoint => 2,
        StyleValueKind::Fraction => 3,
        StyleValueKind::Length => 4,
        StyleValueKind::Color => 5,
        StyleValueKind::Text => 6,
        StyleValueKind::Bytes => 7,
        StyleValueKind::Enum => 8,
        StyleValueKind::SemanticColor => 9,
        StyleValueKind::Gradient => 10,
        StyleValueKind::Shadow => 11,
    });
    match value_type {
        StyleValueType::Boolean
        | StyleValueType::Color
        | StyleValueType::SemanticColor
        | StyleValueType::Gradient
        | StyleValueType::Shadow => {}
        StyleValueType::Integer { min, max } => {
            writer.i64(*min);
            writer.i64(*max);
        }
        StyleValueType::FixedPoint { scale, min_raw, max_raw } => {
            writer.u8(*scale);
            writer.i64(*min_raw);
            writer.i64(*max_raw);
        }
        StyleValueType::Fraction { max_denominator, min_numerator, max_numerator } => {
            writer.u64(*max_denominator);
            writer.i64(*min_numerator);
            writer.i64(*max_numerator);
        }
        StyleValueType::Length { max_fixed, max_percent, max_flex_weight } => {
            writer.u32(*max_fixed);
            writer.u32(*max_percent);
            writer.u32(*max_flex_weight);
        }
        StyleValueType::Text { max_bytes } | StyleValueType::Bytes { max_bytes } => {
            writer.u32(*max_bytes);
        }
        StyleValueType::Enum { values } => {
            writer.u16(
                u16::try_from(values.len())
                    .map_err(|_| StyleBundleError::limit("enum vocabulary exceeds its limit"))?,
            );
            for value in values {
                writer.string(value)?;
            }
        }
    }
    Ok(())
}

pub(super) fn read_value_type(reader: &mut Reader<'_>) -> Result<StyleValueType, StyleBundleError> {
    match reader.u8()? {
        0 => Ok(StyleValueType::Boolean),
        1 => StyleValueType::integer(reader.i64()?, reader.i64()?)
            .map_err(|error| StyleBundleError::invalid_encoding(error.to_string())),
        2 => StyleValueType::fixed_point(reader.u8()?, reader.i64()?, reader.i64()?)
            .map_err(|error| StyleBundleError::invalid_encoding(error.to_string())),
        3 => StyleValueType::fraction(reader.u64()?, reader.i64()?, reader.i64()?)
            .map_err(|error| StyleBundleError::invalid_encoding(error.to_string())),
        4 => Ok(StyleValueType::Length {
            max_fixed: reader.u32()?,
            max_percent: reader.u32()?,
            max_flex_weight: reader.u32()?,
        }),
        5 => Ok(StyleValueType::Color),
        6 => StyleValueType::text(usize::try_from(reader.u32()?).unwrap_or(usize::MAX))
            .map_err(|error| StyleBundleError::invalid_encoding(error.to_string())),
        7 => StyleValueType::bytes(usize::try_from(reader.u32()?).unwrap_or(usize::MAX))
            .map_err(|error| StyleBundleError::invalid_encoding(error.to_string())),
        8 => {
            let count = bounded_count(u32::from(reader.u16()?), MAX_STYLE_ENUM_VALUES)?;
            let mut values = Vec::with_capacity(count);
            for _ in 0..count {
                values.push(reader.string(MAX_STYLE_INITIAL_VALUE_BYTES)?);
            }
            StyleValueType::enumeration(values)
                .map_err(|error| StyleBundleError::invalid_encoding(error.to_string()))
        }
        9 => Ok(StyleValueType::SemanticColor),
        10 => Ok(StyleValueType::Gradient),
        11 => Ok(StyleValueType::Shadow),
        _ => Err(StyleBundleError::invalid_encoding("unknown style value-type tag")),
    }
}

pub(super) fn write_token_value(
    writer: &mut Writer,
    value: &StyleTokenValue,
) -> Result<(), StyleBundleError> {
    match value {
        StyleTokenValue::Literal(value) => {
            writer.u8(0);
            write_style_value(writer, value)?;
        }
        StyleTokenValue::Reference(reference) => {
            writer.u8(1);
            writer.string(reference.namespace())?;
            writer.string(reference.name())?;
        }
    }
    Ok(())
}

pub(super) fn read_token_value(
    reader: &mut Reader<'_>,
) -> Result<StyleTokenValue, StyleBundleError> {
    match reader.u8()? {
        0 => Ok(StyleTokenValue::Literal(read_style_value(reader)?)),
        1 => {
            let namespace = reader.string(MAX_STYLE_THEME_NAMESPACE_BYTES)?;
            let name = reader.string(MAX_STYLE_THEME_TOKEN_NAME_BYTES)?;
            Ok(StyleTokenValue::Reference(
                StyleTokenReference::new(namespace, name)
                    .map_err(|error| StyleBundleError::invalid_encoding(error.to_string()))?,
            ))
        }
        _ => Err(StyleBundleError::invalid_encoding("unknown style token-value tag")),
    }
}

pub(super) fn write_style_value(
    writer: &mut Writer,
    value: &StyleValue,
) -> Result<(), StyleBundleError> {
    match value {
        StyleValue::Gradient(value) => {
            writer.u8(10);
            crate::style_registry::rich_codec::write_gradient(
                |bytes| writer.bytes(bytes),
                value.as_ref(),
            );
        }
        StyleValue::Shadow(value) => {
            writer.u8(11);
            crate::style_registry::rich_codec::write_shadow(
                |bytes| writer.bytes(bytes),
                value.as_ref(),
            );
        }
        StyleValue::Boolean(value) => {
            writer.u8(0);
            writer.u8(u8::from(*value));
        }
        StyleValue::Integer(value) => {
            writer.u8(1);
            writer.i64(*value);
        }
        StyleValue::FixedPoint { raw, scale } => {
            writer.u8(2);
            writer.i64(*raw);
            writer.u8(*scale);
        }
        StyleValue::Fraction { numerator, denominator } => {
            writer.u8(3);
            writer.i64(*numerator);
            writer.u64(*denominator);
        }
        StyleValue::Length(value) => {
            writer.u8(4);
            write_layout_length(writer, *value);
        }
        StyleValue::Color(value) => {
            writer.u8(5);
            write_color(writer, *value);
        }
        StyleValue::SemanticColor(value) => {
            writer.u8(6);
            match value {
                StyleSemanticColor::TerminalDefault => writer.u8(0),
                StyleSemanticColor::Token(token) => {
                    writer.u8(1);
                    writer.string(token)?;
                }
                StyleSemanticColor::Ansi16(index) => {
                    writer.u8(2);
                    writer.u8(*index);
                }
                StyleSemanticColor::Ansi256(index) => {
                    writer.u8(3);
                    writer.u8(*index);
                }
            }
        }
        StyleValue::Text(value) => {
            writer.u8(7);
            writer.string(value)?;
        }
        StyleValue::Bytes(value) => {
            writer.u8(8);
            writer.u32(
                u32::try_from(value.len())
                    .map_err(|_| StyleBundleError::overflow("style byte length overflowed"))?,
            );
            writer.bytes(value);
        }
        StyleValue::Enum(value) => {
            writer.u8(9);
            writer.string(value)?;
        }
    }
    Ok(())
}

pub(super) fn read_style_value(reader: &mut Reader<'_>) -> Result<StyleValue, StyleBundleError> {
    match reader.u8()? {
        0 => match reader.u8()? {
            0 => Ok(StyleValue::Boolean(false)),
            1 => Ok(StyleValue::Boolean(true)),
            _ => Err(StyleBundleError::invalid_encoding("boolean value tag is not canonical")),
        },
        1 => Ok(StyleValue::Integer(reader.i64()?)),
        2 => Ok(StyleValue::fixed_point(reader.i64()?, reader.u8()?)),
        3 => Ok(StyleValue::fraction(reader.i64()?, reader.u64()?)),
        4 => Ok(StyleValue::Length(read_layout_length(reader)?)),
        5 => Ok(StyleValue::Color(read_color(reader)?)),
        6 => match reader.u8()? {
            0 => Ok(StyleValue::SemanticColor(StyleSemanticColor::TerminalDefault)),
            1 => Ok(StyleValue::SemanticColor(
                StyleSemanticColor::token(reader.string(MAX_STYLE_THEME_TOKEN_NAME_BYTES)?)
                    .map_err(|error| StyleBundleError::invalid_encoding(error.to_string()))?,
            )),
            2 => Ok(StyleValue::SemanticColor(StyleSemanticColor::Ansi16(reader.u8()?))),
            3 => Ok(StyleValue::SemanticColor(StyleSemanticColor::Ansi256(reader.u8()?))),
            _ => Err(StyleBundleError::invalid_encoding("semantic color tag is invalid")),
        },
        7 => Ok(StyleValue::Text(reader.string(MAX_STYLE_THEME_VALUE_BYTES)?)),
        8 => {
            let length = bounded_count(reader.u32()?, MAX_STYLE_THEME_BYTES_VALUE)?;
            Ok(StyleValue::Bytes(reader.take(length)?.to_vec()))
        }
        9 => Ok(StyleValue::Enum(reader.string(MAX_STYLE_THEME_VALUE_BYTES)?)),
        10 => {
            let (value, used) = crate::style_registry::rich_codec::read_gradient(
                reader.remaining(),
                super::MAX_STYLE_BUNDLE_BYTES,
            )
            .map_err(|error| registry_error(&error))?;
            reader.take(used)?;
            Ok(StyleValue::Gradient(value))
        }
        11 => {
            let (value, used) = crate::style_registry::rich_codec::read_shadow(
                reader.remaining(),
                super::MAX_STYLE_BUNDLE_BYTES,
            )
            .map_err(|error| registry_error(&error))?;
            reader.take(used)?;
            Ok(StyleValue::Shadow(value))
        }
        _ => Err(StyleBundleError::invalid_encoding("unknown style value tag")),
    }
}

pub(super) fn write_style_length(
    writer: &mut Writer,
    value: &StyleLength,
) -> Result<(), StyleBundleError> {
    match value {
        StyleLength::Layout(value) => {
            writer.u8(0);
            write_layout_length(writer, *value);
        }
        StyleLength::PixelLogical(value) => {
            writer.u8(1);
            writer.u32(*value);
        }
        StyleLength::Viewport { axis, basis_points } => {
            writer.u8(2);
            writer.u8(axis_tag(*axis));
            writer.u32(*basis_points);
        }
        StyleLength::Container { axis, basis_points } => {
            writer.u8(3);
            writer.u8(axis_tag(*axis));
            writer.u32(*basis_points);
        }
        StyleLength::MinMax { minimum, maximum } => {
            writer.u8(4);
            write_style_length(writer, minimum)?;
            write_style_length(writer, maximum)?;
        }
    }
    Ok(())
}

pub(super) fn read_style_length(reader: &mut Reader<'_>) -> Result<StyleLength, StyleBundleError> {
    read_style_length_at(reader, 0)
}

pub(super) fn read_style_length_at(
    reader: &mut Reader<'_>,
    depth: usize,
) -> Result<StyleLength, StyleBundleError> {
    if depth > crate::MAX_STYLE_UNIT_DEPTH {
        return Err(StyleBundleError::limit("style bundle length nesting exceeds its limit"));
    }
    let value = match reader.u8()? {
        0 => StyleLength::Layout(read_layout_length(reader)?),
        1 => StyleLength::PixelLogical(reader.u32()?),
        2 => StyleLength::Viewport {
            axis: axis_from_tag(reader.u8()?)?,
            basis_points: reader.u32()?,
        },
        3 => StyleLength::Container {
            axis: axis_from_tag(reader.u8()?)?,
            basis_points: reader.u32()?,
        },
        4 => StyleLength::try_minmax(
            read_style_length_at(reader, depth + 1)?,
            read_style_length_at(reader, depth + 1)?,
        )
        .map_err(|error| StyleBundleError::invalid_encoding(error.to_string()))?,
        _ => return Err(StyleBundleError::invalid_encoding("unknown style length tag")),
    };
    value.validate().map_err(|error| StyleBundleError::invalid_encoding(error.to_string()))?;
    Ok(value)
}

pub(super) fn write_layout_length(writer: &mut Writer, value: crate::LayoutLength) {
    match value {
        crate::LayoutLength::Fixed(value) => {
            writer.u8(0);
            writer.u32(value);
        }
        crate::LayoutLength::Percent(value) => {
            writer.u8(1);
            writer.u32(value);
        }
        crate::LayoutLength::Auto => writer.u8(2),
        crate::LayoutLength::Flex { grow, shrink } => {
            writer.u8(3);
            writer.u32(grow);
            writer.u32(shrink);
        }
    }
}

pub(super) fn read_layout_length(
    reader: &mut Reader<'_>,
) -> Result<crate::LayoutLength, StyleBundleError> {
    match reader.u8()? {
        0 => Ok(crate::LayoutLength::Fixed(reader.u32()?)),
        1 => Ok(crate::LayoutLength::Percent(reader.u32()?)),
        2 => Ok(crate::LayoutLength::Auto),
        3 => Ok(crate::LayoutLength::Flex { grow: reader.u32()?, shrink: reader.u32()? }),
        _ => Err(StyleBundleError::invalid_encoding("unknown layout length tag")),
    }
}

pub(super) fn write_color(writer: &mut Writer, value: PaintColor) {
    writer.u8(value.red);
    writer.u8(value.green);
    writer.u8(value.blue);
    writer.u8(value.alpha);
}

pub(super) fn read_color(reader: &mut Reader<'_>) -> Result<PaintColor, StyleBundleError> {
    Ok(PaintColor::rgba(reader.u8()?, reader.u8()?, reader.u8()?, reader.u8()?))
}

pub(super) fn axis_tag(axis: crate::StyleUnitAxis) -> u8 {
    match axis {
        crate::StyleUnitAxis::Width => 0,
        crate::StyleUnitAxis::Height => 1,
    }
}

pub(super) fn axis_from_tag(tag: u8) -> Result<crate::StyleUnitAxis, StyleBundleError> {
    match tag {
        0 => Ok(crate::StyleUnitAxis::Width),
        1 => Ok(crate::StyleUnitAxis::Height),
        _ => Err(StyleBundleError::invalid_encoding("unknown style unit axis tag")),
    }
}

pub(super) fn diagnostic_kind_tag(kind: SourceDiagnosticKind) -> u8 {
    match kind {
        SourceDiagnosticKind::FileTooLarge => 0,
        SourceDiagnosticKind::InvalidUtf8 => 1,
        SourceDiagnosticKind::TooManyCandidates => 2,
        SourceDiagnosticKind::TokenTooLong => 3,
        SourceDiagnosticKind::IncompleteString => 4,
        SourceDiagnosticKind::ConstructedFragment => 5,
        SourceDiagnosticKind::EmptyGlob => 6,
        SourceDiagnosticKind::InvalidRoot => 7,
        SourceDiagnosticKind::ScanLimitExceeded => 8,
    }
}

pub(super) fn diagnostic_kind_from_tag(tag: u8) -> Result<SourceDiagnosticKind, StyleBundleError> {
    match tag {
        0 => Ok(SourceDiagnosticKind::FileTooLarge),
        1 => Ok(SourceDiagnosticKind::InvalidUtf8),
        2 => Ok(SourceDiagnosticKind::TooManyCandidates),
        3 => Ok(SourceDiagnosticKind::TokenTooLong),
        4 => Ok(SourceDiagnosticKind::IncompleteString),
        5 => Ok(SourceDiagnosticKind::ConstructedFragment),
        6 => Ok(SourceDiagnosticKind::EmptyGlob),
        7 => Ok(SourceDiagnosticKind::InvalidRoot),
        8 => Ok(SourceDiagnosticKind::ScanLimitExceeded),
        _ => Err(StyleBundleError::invalid_encoding("unknown source diagnostic tag")),
    }
}
