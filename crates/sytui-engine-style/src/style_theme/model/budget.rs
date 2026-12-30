//! Rich-storage accounting for theme values, references and dependencies.

use crate::{EngineError, RichStyleBudget};
use crate::{RichStyleScope, reserve_rich_vector};
use core::convert::Infallible;

pub(super) trait ThemeAccounting {
    type Error;
    const ACTIVE: bool;
    const UNSCOPED_VALUES: bool = false;
    fn charge(&mut self, bytes: Option<usize>) -> Result<(), Self::Error>;
    fn release(&mut self, bytes: Option<usize>) -> Result<(), Self::Error>;
    fn checkpoint(&self) -> usize;
    fn settle(&mut self, checkpoint: usize, retained: Option<usize>) -> Result<(), Self::Error>;
    fn vector<T>(
        &mut self,
        values: &mut Vec<T>,
        additional: usize,
        charged: &mut usize,
    ) -> Result<(), Self::Error>;
}

// Standalone resolution has no session ledger and keeps its infallible API.
pub(super) struct Unaccounted;
impl ThemeAccounting for Unaccounted {
    type Error = Infallible;
    const ACTIVE: bool = false;
    fn charge(&mut self, _: Option<usize>) -> Result<(), Infallible> {
        Ok(())
    }
    fn release(&mut self, _: Option<usize>) -> Result<(), Infallible> {
        Ok(())
    }
    fn checkpoint(&self) -> usize {
        0
    }
    fn settle(&mut self, _: usize, _: Option<usize>) -> Result<(), Infallible> {
        Ok(())
    }
    fn vector<T>(&mut self, _: &mut Vec<T>, _: usize, _: &mut usize) -> Result<(), Infallible> {
        Ok(())
    }
}

pub(super) fn unaccounted<T>(result: Result<T, Infallible>) -> T {
    match result {
        Ok(value) => value,
        Err(never) => match never {},
    }
}

impl ThemeAccounting for RichStyleScope<'_, '_> {
    type Error = EngineError;
    const ACTIVE: bool = true;
    fn charge(&mut self, bytes: Option<usize>) -> Result<(), EngineError> {
        RichStyleBudget::reserve(self, bytes.ok_or_else(overflow)?)
    }
    fn release(&mut self, bytes: Option<usize>) -> Result<(), EngineError> {
        RichStyleBudget::release_after_drop(self, bytes.ok_or_else(overflow)?)
    }
    fn checkpoint(&self) -> usize {
        RichStyleScope::checkpoint(self)
    }
    fn settle(&mut self, checkpoint: usize, retained: Option<usize>) -> Result<(), EngineError> {
        self.settle_since(checkpoint, retained.ok_or_else(overflow)?)
    }
    fn vector<T>(
        &mut self,
        values: &mut Vec<T>,
        additional: usize,
        charged: &mut usize,
    ) -> Result<(), EngineError> {
        reserve_rich_vector(values, additional, charged, self)
    }
}

pub(super) fn overflow() -> EngineError {
    EngineError::invalid_input("rich theme storage overflowed")
}

pub(super) fn clone_value<B: ThemeAccounting>(
    value: &crate::StyleValue,
    account: &mut B,
) -> Result<crate::StyleValue, B::Error> {
    if B::ACTIVE && (B::UNSCOPED_VALUES || crate::style_value_residency::is_rich(value)) {
        account.charge(tracked_value_bytes::<B>(value, crate::RichStyleMeasure::Clone))?;
    }
    Ok(value.clone())
}

pub(super) fn clone_reference<B: ThemeAccounting>(
    value: &super::StyleTokenReference,
    rich: bool,
    account: &mut B,
) -> Result<super::StyleTokenReference, B::Error> {
    if B::ACTIVE && rich {
        account.charge(value.rich_storage_bytes(crate::RichStyleMeasure::Clone))?;
    }
    Ok(value.clone())
}

pub(super) fn insert_dependency<B: ThemeAccounting>(
    set: &mut super::StyleDependencySet,
    value: &super::StyleTokenReference,
    rich: bool,
    account: &mut B,
) -> Result<(), B::Error> {
    if !set.tokens.contains(value) {
        if B::ACTIVE && rich {
            account.charge(crate::style_value_residency::btree_entry_bytes::<
                super::StyleTokenReference,
                (),
            >())?;
        }
        set.tokens.insert(clone_reference(value, rich, account)?);
    }
    Ok(())
}

pub(super) fn extend_dependencies<B: ThemeAccounting>(
    set: &mut super::StyleDependencySet,
    source: &super::StyleDependencySet,
    rich: bool,
    account: &mut B,
) -> Result<(), B::Error> {
    for token in &source.tokens {
        insert_dependency(set, token, rich, account)?;
    }
    Ok(())
}

pub(super) fn rich_property(
    registry: &crate::StyleRegistry,
    property: Option<crate::StylePropertyId>,
) -> bool {
    property.and_then(|property| registry.get(property)).is_some_and(|entry| {
        matches!(
            entry.value_type(),
            crate::StyleValueType::Gradient | crate::StyleValueType::Shadow
        )
    })
}

pub(super) fn diagnostic_bytes<B: ThemeAccounting>(
    registry: &crate::StyleRegistry,
    values: &Vec<super::StyleThemeDiagnostic>,
) -> Option<usize> {
    use crate::style_value_residency::string_bytes;
    use crate::{RichStyleMeasure, vector_bytes};
    let mut bytes = 0_usize;
    let mut rich = false;
    for value in values.iter().filter(|value| tracked_diagnostic::<B>(registry, value.property)) {
        rich = true;
        bytes = bytes
            .checked_add(string_bytes(&value.message, RichStyleMeasure::Resident))?
            .checked_add(super::rich_residency::token_vector_bytes(
                &value.provenance,
                RichStyleMeasure::Resident,
            )?)?;
        if let Some(token) = &value.token {
            bytes = bytes.checked_add(token.rich_storage_bytes(RichStyleMeasure::Resident)?)?;
        }
    }
    if rich {
        bytes = bytes.checked_add(vector_bytes(values, RichStyleMeasure::Resident)?)?;
    }
    Some(bytes)
}

pub(super) fn reserve_diagnostic<B: ThemeAccounting>(
    registry: &crate::StyleRegistry,
    values: &mut Vec<super::StyleThemeDiagnostic>,
    property: Option<crate::StylePropertyId>,
    message_bytes: usize,
    account: &mut B,
) -> Result<(), B::Error> {
    if B::ACTIVE {
        let previous = values.iter().any(|value| tracked_diagnostic::<B>(registry, value.property));
        if previous || tracked_diagnostic::<B>(registry, property) {
            let mut charged = if previous {
                values.capacity() * core::mem::size_of::<super::StyleThemeDiagnostic>()
            } else {
                0
            };
            account.vector(values, 1, &mut charged)?;
        }
        if tracked_diagnostic::<B>(registry, property) {
            account.charge(Some(message_bytes))?;
        }
    }
    Ok(())
}

struct MessageBytes(usize);
impl core::fmt::Write for MessageBytes {
    fn write_str(&mut self, s: &str) -> core::fmt::Result {
        self.0 = self.0.saturating_add(s.len());
        Ok(())
    }
}

struct TokenPath<'a>(&'a [super::StyleTokenReference]);
impl core::fmt::Display for TokenPath<'_> {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        for (index, token) in self.0.iter().enumerate() {
            if index != 0 {
                f.write_str(" -> ")?;
            }
            write!(f, "{token}")?;
        }
        Ok(())
    }
}

fn diagnostic_message<B: ThemeAccounting>(
    registry: &crate::StyleRegistry,
    diagnostics: &mut Vec<super::StyleThemeDiagnostic>,
    property: Option<crate::StylePropertyId>,
    arguments: core::fmt::Arguments<'_>,
    account: &mut B,
) -> Result<String, B::Error> {
    let mut size = MessageBytes(0);
    #[expect(
        clippy::let_underscore_must_use,
        reason = "formatting into an in-memory buffer cannot fail"
    )]
    let _ = core::fmt::write(&mut size, arguments);
    reserve_diagnostic(registry, diagnostics, property, size.0, account)?;
    let mut message = String::with_capacity(size.0);
    #[expect(
        clippy::let_underscore_must_use,
        reason = "formatting into an in-memory buffer cannot fail"
    )]
    let _ = core::fmt::write(&mut message, arguments);
    Ok(message)
}

pub(super) fn path_diagnostic<B: ThemeAccounting>(
    registry: &crate::StyleRegistry,
    diagnostics: &mut Vec<super::StyleThemeDiagnostic>,
    code: super::StyleThemeDiagnosticCode,
    property: Option<crate::StylePropertyId>,
    path: (Option<super::StyleTokenReference>, Vec<super::StyleTokenReference>),
    reason: &str,
    account: &mut B,
) -> Result<(), B::Error> {
    let (token, provenance) = path;
    let message = diagnostic_message(
        registry,
        diagnostics,
        property,
        format_args!("{}: {reason} ({})", code.as_str(), TokenPath(&provenance)),
        account,
    )?;
    diagnostics.push(super::StyleThemeDiagnostic { code, property, token, provenance, message });
    Ok(())
}

pub(super) fn schema_diagnostic<B: ThemeAccounting>(
    registry: &crate::StyleRegistry,
    diagnostics: &mut Vec<super::StyleThemeDiagnostic>,
    property: crate::StylePropertyId,
    token: Option<super::StyleTokenReference>,
    provenance: Vec<super::StyleTokenReference>,
    account: &mut B,
) -> Result<(), B::Error> {
    let code = super::StyleThemeDiagnosticCode::SchemaMismatch;
    let message = diagnostic_message(
        registry,
        diagnostics,
        Some(property),
        format_args!(
            "{}: property {} rejected the resolved theme value",
            code.as_str(),
            property.get()
        ),
        account,
    )?;
    diagnostics.push(super::StyleThemeDiagnostic {
        code,
        property: Some(property),
        token,
        provenance,
        message,
    });
    Ok(())
}

pub(super) fn invalid_token_diagnostic<B: ThemeAccounting>(
    registry: &crate::StyleRegistry,
    diagnostics: &mut Vec<super::StyleThemeDiagnostic>,
    property: Option<crate::StylePropertyId>,
    name: &str,
    account: &mut B,
) -> Result<(), B::Error> {
    let code = super::StyleThemeDiagnosticCode::Unresolved;
    let message = diagnostic_message(
        registry,
        diagnostics,
        property,
        format_args!("{}: semantic color token {:?} is invalid", code.as_str(), name),
        account,
    )?;
    diagnostics.push(super::StyleThemeDiagnostic {
        code,
        property,
        token: None,
        provenance: Vec::new(),
        message,
    });
    Ok(())
}

pub(super) fn named_reference<B: ThemeAccounting>(
    name: &str,
    rich: bool,
    account: &mut B,
) -> Result<Option<super::StyleTokenReference>, B::Error> {
    let bytes = super::STYLE_THEME_DEFAULT_NAMESPACE.len().checked_add(name.len());
    if B::ACTIVE && rich {
        account.charge(bytes)?;
    }
    if let Ok(reference) = super::StyleTokenReference::named(name.to_owned()) {
        Ok(Some(reference))
    } else {
        if B::ACTIVE && rich {
            account.release(bytes)?;
        }
        Ok(None)
    }
}

pub(super) fn release_reference<B: ThemeAccounting>(
    reference: super::StyleTokenReference,
    rich: bool,
    account: &mut B,
) -> Result<(), B::Error> {
    let bytes = if B::ACTIVE && rich {
        reference.rich_storage_bytes(crate::RichStyleMeasure::Resident)
    } else {
        Some(0)
    };
    drop(reference);
    if B::ACTIVE && rich {
        account.release(bytes)?;
    }
    Ok(())
}

pub(super) fn unknown_property_diagnostic<B: ThemeAccounting>(
    registry: &crate::StyleRegistry,
    diagnostics: &mut Vec<super::StyleThemeDiagnostic>,
    property: crate::StylePropertyId,
    account: &mut B,
) -> Result<(), B::Error> {
    let code = super::StyleThemeDiagnosticCode::UnknownProperty;
    let message = diagnostic_message(
        registry,
        diagnostics,
        Some(property),
        format_args!(
            "{}: property {} is absent from the style registry",
            code.as_str(),
            property.get()
        ),
        account,
    )?;
    diagnostics.push(super::StyleThemeDiagnostic {
        code,
        property: Some(property),
        token: None,
        provenance: Vec::new(),
        message,
    });
    Ok(())
}

pub(super) fn tracked_value_bytes<B: ThemeAccounting>(
    value: &crate::StyleValue,
    measure: crate::RichStyleMeasure,
) -> Option<usize> {
    if B::UNSCOPED_VALUES {
        crate::style_value_residency::owned_value_bytes(value, measure)
    } else {
        crate::style_value_residency::value_bytes(value, measure)
    }
}
fn tracked_diagnostic<B: ThemeAccounting>(
    registry: &crate::StyleRegistry,
    property: Option<crate::StylePropertyId>,
) -> bool {
    (B::UNSCOPED_VALUES && property.is_none()) || rich_property(registry, property)
}

#[cfg(feature = "unsent-mutations")]
pub(super) struct AuthoringAccounting<'a, 'b>(pub(super) RichStyleScope<'a, 'b>);
#[cfg(feature = "unsent-mutations")]
impl ThemeAccounting for AuthoringAccounting<'_, '_> {
    type Error = EngineError;
    const ACTIVE: bool = true;
    const UNSCOPED_VALUES: bool = true;
    fn charge(&mut self, bytes: Option<usize>) -> Result<(), EngineError> {
        ThemeAccounting::charge(&mut self.0, bytes)
    }
    fn release(&mut self, bytes: Option<usize>) -> Result<(), EngineError> {
        ThemeAccounting::release(&mut self.0, bytes)
    }
    fn checkpoint(&self) -> usize {
        self.0.checkpoint()
    }
    fn settle(&mut self, checkpoint: usize, retained: Option<usize>) -> Result<(), EngineError> {
        ThemeAccounting::settle(&mut self.0, checkpoint, retained)
    }
    fn vector<T>(
        &mut self,
        values: &mut Vec<T>,
        additional: usize,
        charged: &mut usize,
    ) -> Result<(), EngineError> {
        ThemeAccounting::vector(&mut self.0, values, additional, charged)
    }
}
