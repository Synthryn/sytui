use sytui_protocol::StyleAuthoringList;

use super::{AuthoringResult, fields};
use crate::RichStyleBudget;

pub(super) struct Conditions<'a> {
    values: Vec<&'a str>,
}

impl<'a> Conditions<'a> {
    pub(super) fn read(
        source: Option<StyleAuthoringList<'a>>,
        budget: &mut dyn RichStyleBudget,
    ) -> AuthoringResult<Self> {
        let count = source.as_ref().map_or(0, ExactSizeIterator::len);
        let bytes = count.checked_mul(core::mem::size_of::<&str>()).ok_or_else(|| {
            crate::EngineError::invalid_input("authoring condition storage overflowed")
        })?;
        budget.reserve(bytes)?;
        let mut values = Vec::with_capacity(count);
        if let Some(source) = source {
            for value in source {
                values.push(fields::text(value?, "condition")?);
            }
        }
        values.sort_unstable();
        values.dedup();
        Ok(Self { values })
    }

    pub(super) fn contains(&self, value: &str) -> bool {
        self.values.binary_search(&value).is_ok()
    }
}
