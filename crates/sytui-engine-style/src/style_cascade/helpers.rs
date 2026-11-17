use super::{
    CompiledStyleValue, ComputedStyle, MAX_STYLE_CASCADE_DECLARATIONS, StyleCascade,
    StyleCascadeError, StyleCascadeInput, StyleCascadeLayer, StyleCatalog, StyleCatalogEntry,
    StyleLength, StylePropertyId, StyleValue, StyleValueSlot,
};

pub(super) fn validate_compiled_value(
    entry: &StyleCatalogEntry,
    value: &CompiledStyleValue,
    slots: &[StyleValueSlot],
) -> Result<(), StyleCascadeError> {
    match value {
        CompiledStyleValue::Static(value) => entry
            .validate_value(value)
            .map_err(|error| StyleCascadeError::invalid_value(entry.name(), &error.to_string())),
        CompiledStyleValue::Length(length) => validate_compiled_length(entry, length),
        CompiledStyleValue::Slot(slot) => {
            if slot.property() != entry.id() || slot.value_type() != entry.value_type() {
                return Err(StyleCascadeError::invalid_value(
                    entry.name(),
                    "runtime slot schema does not match the property",
                ));
            }
            if slots.get(slot.index()) != Some(slot) {
                return Err(StyleCascadeError::invalid_value(
                    entry.name(),
                    "runtime slot is not present at its declared index",
                ));
            }
            Ok(())
        }
    }
}

fn validate_compiled_length(
    entry: &StyleCatalogEntry,
    length: &StyleLength,
) -> Result<(), StyleCascadeError> {
    let crate::StyleValueType::Length { max_fixed, max_percent, max_flex_weight } =
        entry.value_type()
    else {
        return Err(StyleCascadeError::invalid_value(
            entry.name(),
            "typed length does not match the property schema",
        ));
    };
    length
        .validate()
        .map_err(|error| StyleCascadeError::invalid_value(entry.name(), &error.to_string()))?;
    validate_length_schema(length, *max_fixed, *max_percent, *max_flex_weight)
        .map_err(|detail| StyleCascadeError::invalid_value(entry.name(), &detail))?;
    if !matches!(entry.value_policy(), crate::StyleCatalogValuePolicy::Registry)
        && length.layout_length().is_none()
    {
        return Err(StyleCascadeError::invalid_value(
            entry.name(),
            "this property only accepts canonical layout lengths",
        ));
    }
    if let Some(length) = length.layout_length() {
        entry
            .validate_value(&StyleValue::Length(length))
            .map_err(|error| StyleCascadeError::invalid_value(entry.name(), &error.to_string()))?;
    }
    Ok(())
}

fn validate_length_schema(
    length: &StyleLength,
    max_fixed: u32,
    max_percent: u32,
    max_flex_weight: u32,
) -> Result<(), String> {
    match length {
        StyleLength::Layout(crate::LayoutLength::Fixed(value)) if *value <= max_fixed => Ok(()),
        StyleLength::Layout(crate::LayoutLength::Fixed(_)) => {
            Err("cell length exceeds the property schema".to_owned())
        }
        StyleLength::Layout(crate::LayoutLength::Percent(value)) if *value <= max_percent => Ok(()),
        StyleLength::Layout(crate::LayoutLength::Percent(_)) => {
            Err("percentage exceeds the property schema".to_owned())
        }
        StyleLength::Layout(crate::LayoutLength::Flex { grow, shrink })
            if *grow <= max_flex_weight && *shrink <= max_flex_weight =>
        {
            Ok(())
        }
        StyleLength::Layout(crate::LayoutLength::Flex { .. }) => {
            Err("fraction length exceeds the property schema".to_owned())
        }
        StyleLength::Layout(crate::LayoutLength::Auto) => Ok(()),
        StyleLength::PixelLogical(value) if *value <= max_fixed => Ok(()),
        StyleLength::PixelLogical(_) => Err("logical pixels exceed the property schema".to_owned()),
        StyleLength::Viewport { basis_points, .. }
        | StyleLength::Container { basis_points, .. }
            if *basis_points <= max_percent =>
        {
            Ok(())
        }
        StyleLength::Viewport { .. } | StyleLength::Container { .. } => {
            Err("relative percentage exceeds the property schema".to_owned())
        }
        StyleLength::MinMax { minimum, maximum } => {
            validate_length_schema(minimum, max_fixed, max_percent, max_flex_weight)?;
            validate_length_schema(maximum, max_fixed, max_percent, max_flex_weight)
        }
    }
}

/// Resolve a cascade without retaining a resolver value.
///
/// # Errors
///
/// Returns the same bounded admission errors as [`StyleCascade::resolve`].
pub fn resolve_style_cascade(
    catalog: &StyleCatalog,
    input: &StyleCascadeInput,
) -> Result<ComputedStyle, StyleCascadeError> {
    StyleCascade::new(catalog).resolve(input)
}

pub(super) fn expanded_properties(
    catalog: &StyleCatalog,
    property: StylePropertyId,
    name: &str,
) -> Result<([StylePropertyId; 5], usize), StyleCascadeError> {
    let targets = crate::style_catalog::shorthand_properties(name);
    let mut properties = [property; 5];
    for (slot, target) in properties.iter_mut().zip(targets) {
        *slot = catalog
            .get_by_name(crate::STYLE_CORE_NAMESPACE, target)
            .ok_or_else(|| StyleCascadeError::unknown_property(property))?
            .id();
    }
    Ok((properties, targets.len() + 1))
}
pub(super) fn is_shorthand_longhand(
    catalog: &StyleCatalog,
    property: StylePropertyId,
    name: &str,
) -> bool {
    catalog.get(property).is_some_and(|entry| {
        crate::style_catalog::shorthand_properties(name).contains(&entry.name())
    })
}

pub(super) fn ensure_source_declaration_bound(len: usize) -> Result<(), StyleCascadeError> {
    if len > MAX_STYLE_CASCADE_DECLARATIONS {
        Err(StyleCascadeError::limit("style cascade declaration limit exceeded"))
    } else {
        Ok(())
    }
}

pub(super) fn next_authored_order(
    layer_orders: &mut [usize; StyleCascadeLayer::ALL.len()],
    layer: StyleCascadeLayer,
) -> Result<usize, StyleCascadeError> {
    let index = usize::from(layer.precedence());
    let order = layer_orders[index]
        .checked_add(1)
        .ok_or_else(|| StyleCascadeError::limit("style declaration order overflow"))?;
    if order > MAX_STYLE_CASCADE_DECLARATIONS {
        return Err(StyleCascadeError::limit("style declaration order exceeds its bound"));
    }
    layer_orders[index] = order;
    Ok(order)
}
