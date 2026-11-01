use sytui_protocol::{StyleAuthoring, StyleAuthoringKind, StyleAuthoringList, StyleAuthoringValue};

use super::{
    AuthoringError, AuthoringResult,
    fields::{self, Fields},
    patch::Patch,
    theme,
};

pub(super) struct Node<'a> {
    pub(super) recipe: Option<&'a str>,
    pub(super) component: Option<Patch<'a>>,
    pub(super) class_utilities: Option<&'a str>,
    pub(super) utilities: Option<StyleAuthoringValue<'a>>,
    pub(super) conditions: Option<StyleAuthoringList<'a>>,
    pub(super) inline: Option<Patch<'a>>,
}

impl<'a> Node<'a> {
    pub(super) fn read(source: &StyleAuthoring<'a>) -> AuthoringResult<Self> {
        if source.kind() != StyleAuthoringKind::Node {
            return Err(AuthoringError::invalid("node packet kind"));
        }
        let mut fields = Fields::read(
            source.root(),
            ["recipe", "componentVariant", "classUtilities", "utilities", "conditions", "style"],
            "node",
        )?;
        let recipe = fields.take(0).map(|value| fields::text(value, "recipe name")).transpose()?;
        let component = fields
            .take(1)
            .map(|value| Patch::read(fields::record(value, "component variant")?))
            .transpose()?;
        let class_utilities =
            fields.take(2).map(|value| fields::text(value, "class utilities")).transpose()?;
        let utilities = fields.take(3);
        if let Some(value) = &utilities {
            match value {
                StyleAuthoringValue::Text(_) => {}
                StyleAuthoringValue::List(values) => {
                    for value in values.clone() {
                        fields::text(value?, "utility group")?;
                    }
                }
                _ => return Err(AuthoringError::invalid("utilities")),
            }
        }
        let conditions = fields.take(4).map(theme::conditions).transpose()?;
        let inline = fields
            .take(5)
            .map(|value| Patch::read(fields::record(value, "inline style")?))
            .transpose()?;
        Ok(Self { recipe, component, class_utilities, utilities, conditions, inline })
    }
}
