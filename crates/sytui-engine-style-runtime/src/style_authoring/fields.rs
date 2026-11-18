use sytui_protocol::{StyleAuthoringRecord, StyleAuthoringValue};

use super::{AuthoringError, AuthoringResult};

pub(super) struct Fields<'a, const N: usize> {
    values: [Option<StyleAuthoringValue<'a>>; N],
    label: &'static str,
}

impl<'a, const N: usize> Fields<'a, N> {
    pub(super) fn read(
        record: StyleAuthoringRecord<'a>,
        names: [&str; N],
        label: &'static str,
    ) -> AuthoringResult<Self> {
        let mut values = std::array::from_fn(|_| None);
        for entry in record {
            let entry = entry?;
            let Some(index) = names.iter().position(|name| *name == entry.key) else {
                return Err(AuthoringError::invalid(label));
            };
            values[index] = Some(entry.value);
        }
        Ok(Self { values, label })
    }

    pub(super) fn take(&mut self, index: usize) -> Option<StyleAuthoringValue<'a>> {
        self.values.get_mut(index).and_then(Option::take)
    }

    pub(super) fn require(&mut self, index: usize) -> AuthoringResult<StyleAuthoringValue<'a>> {
        self.take(index).ok_or_else(|| AuthoringError::invalid(self.label))
    }

    pub(super) fn iter(&self) -> impl Iterator<Item = (usize, &StyleAuthoringValue<'a>)> {
        self.values
            .iter()
            .enumerate()
            .filter_map(|(index, value)| value.as_ref().map(|value| (index, value)))
    }

    pub(super) fn is_empty(&self) -> bool {
        self.values.iter().all(Option::is_none)
    }
}

pub(super) fn record<'a>(
    value: StyleAuthoringValue<'a>,
    label: &'static str,
) -> AuthoringResult<StyleAuthoringRecord<'a>> {
    match value {
        StyleAuthoringValue::Record(value) => Ok(value),
        _ => Err(AuthoringError::invalid(label)),
    }
}

#[expect(
    clippy::needless_pass_by_value,
    reason = "decoded values are consumed once at each call site, like the other field readers"
)]
pub(super) fn text<'a>(
    value: StyleAuthoringValue<'a>,
    label: &'static str,
) -> AuthoringResult<&'a str> {
    match value {
        StyleAuthoringValue::Text(value) => Ok(value),
        _ => Err(AuthoringError::invalid(label)),
    }
}

#[expect(
    clippy::needless_pass_by_value,
    reason = "decoded values are consumed once at each call site, like the other field readers"
)]
pub(super) fn boolean(
    value: StyleAuthoringValue<'_>,
    label: &'static str,
) -> AuthoringResult<bool> {
    match value {
        StyleAuthoringValue::Boolean(value) => Ok(value),
        _ => Err(AuthoringError::invalid(label)),
    }
}

#[expect(
    clippy::needless_pass_by_value,
    reason = "decoded values are consumed once at each call site, like the other field readers"
)]
pub(super) fn integer(
    value: StyleAuthoringValue<'_>,
    minimum: i32,
    maximum: i32,
    label: &'static str,
) -> AuthoringResult<i32> {
    let StyleAuthoringValue::Number(value) = value else {
        return Err(AuthoringError::invalid(label));
    };
    if !value.is_finite()
        || value.fract() != 0.0
        || value < f64::from(minimum)
        || value > f64::from(maximum)
    {
        return Err(AuthoringError::invalid(label));
    }
    // The finite, integral i32 bounds above make this conversion exact.
    #[expect(clippy::cast_possible_truncation, reason = "finite integral i32 bounds checked above")]
    let value = value as i32;
    Ok(value)
}

pub(super) fn keyword<'a>(
    value: StyleAuthoringValue<'a>,
    allowed: &[&str],
    label: &'static str,
) -> AuthoringResult<&'a str> {
    let value = text(value, label)?;
    if allowed.contains(&value) { Ok(value) } else { Err(AuthoringError::invalid(label)) }
}
