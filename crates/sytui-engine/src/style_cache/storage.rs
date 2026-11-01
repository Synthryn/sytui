use crate::style_ir::StyleIR;
use crate::{InternedUtilityList, StyleProgram, StyleValue, StyleValueCompilation};

#[derive(Clone, Debug, Eq, PartialEq)]
pub(super) struct CacheEntry {
    pub(super) program: StyleProgram,
    pub(super) style_ir: Option<StyleIR>,
    pub(super) weight: usize,
    pub(super) stamp: u64,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub(super) struct CompilationEntry {
    pub(super) compilation: StyleValueCompilation,
    pub(super) weight: usize,
    pub(super) stamp: u64,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) struct InternedEntry {
    pub(super) weight: usize,
    pub(super) stamp: u64,
}

pub(super) fn style_weight(program: &StyleProgram, style_ir: Option<&StyleIR>) -> usize {
    let declaration_weight = program
        .declarations()
        .iter()
        .map(|declaration| declaration.source_span().len().saturating_add(32))
        .fold(0usize, usize::saturating_add);
    let compilation_weight = program
        .slots()
        .iter()
        .map(|slot| {
            slot.expression().name().len().saturating_add(
                slot.expression().arguments().iter().map(String::len).sum::<usize>(),
            )
        })
        .fold(0usize, usize::saturating_add);
    let value_weight = program
        .values()
        .iter()
        .map(|(property, value)| {
            (property.get() as usize).saturating_add(style_value_weight(value))
        })
        .fold(0usize, usize::saturating_add);
    let dependency_weight = program
        .dependencies()
        .tokens()
        .iter()
        .map(|token| token.qualified_name().len())
        .fold(0usize, usize::saturating_add);
    let parameter_weight = program
        .parameters()
        .declarations()
        .iter()
        .map(|declaration| {
            declaration
                .name()
                .len()
                .saturating_add(style_value_type_weight(declaration.value_type()))
                .saturating_add(parameter_value_weight(declaration.default_value()))
                .saturating_add(32)
        })
        .fold(0usize, usize::saturating_add)
        .saturating_add(
            program
                .parameters()
                .values()
                .values()
                .map(parameter_value_weight)
                .fold(0usize, usize::saturating_add),
        );
    declaration_weight
        .saturating_add(compilation_weight)
        .saturating_add(value_weight)
        .saturating_add(dependency_weight)
        .saturating_add(parameter_weight)
        .saturating_add(style_ir.map_or(0, |style| style.canonical_bytes().len()))
        .max(1)
}

fn style_value_type_weight(value_type: &crate::StyleValueType) -> usize {
    match value_type {
        crate::StyleValueType::Enum { values } => {
            values.iter().map(String::len).fold(0usize, usize::saturating_add)
        }
        _ => std::mem::size_of_val(value_type),
    }
}

fn parameter_value_weight(value: &crate::StyleValue) -> usize {
    style_value_weight(value)
}

pub(super) fn utility_list_weight(list: &InternedUtilityList) -> usize {
    list.source().len().saturating_add(list.tokens().len().saturating_mul(64)).saturating_add(32)
}

pub(super) fn compilation_weight(compilation: &StyleValueCompilation) -> usize {
    let declarations = compilation
        .declarations()
        .iter()
        .map(|declaration| declaration.source_span().len().saturating_add(32))
        .fold(0usize, usize::saturating_add);
    let values = compilation
        .declarations()
        .iter()
        .map(|declaration| match declaration.value() {
            crate::CompiledStyleValue::Static(value) => style_value_weight(value),
            crate::CompiledStyleValue::Length(length) => std::mem::size_of_val(length),
            crate::CompiledStyleValue::Slot(slot) => slot.expression().name().len().saturating_add(
                slot.expression().arguments().iter().map(String::len).sum::<usize>(),
            ),
        })
        .fold(0usize, usize::saturating_add);
    declarations
        .saturating_add(values)
        .saturating_add(compilation.slots().len().saturating_mul(32))
        .max(1)
}

fn style_value_weight(value: &StyleValue) -> usize {
    match value {
        StyleValue::Boolean(_) => 1,
        StyleValue::Integer(_) => 8,
        StyleValue::FixedPoint { .. } => 9,
        StyleValue::Fraction { .. } | StyleValue::Length(_) => 16,
        StyleValue::Color(_) => 4,
        StyleValue::SemanticColor(color) => match color {
            crate::StyleSemanticColor::TerminalDefault => 1,
            crate::StyleSemanticColor::Token(token) => token.len(),
            crate::StyleSemanticColor::Ansi16(_) | crate::StyleSemanticColor::Ansi256(_) => 2,
        },
        StyleValue::Text(value) | StyleValue::Enum(value) => value.len(),
        StyleValue::Bytes(value) => value.len(),
        StyleValue::Gradient(value) => core::mem::size_of_val(value).saturating_add(
            value.as_ref().map_or(0, |value| value.owned_capacity_bytes().unwrap_or(usize::MAX)),
        ),
        StyleValue::Shadow(value) => core::mem::size_of_val(value)
            .saturating_add(value.as_ref().map_or(0, crate::StyleShadow::owned_capacity_bytes)),
    }
}
