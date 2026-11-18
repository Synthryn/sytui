//! Validation of mutation operations, including the revision each operation requires.

use alloc::vec::Vec;

use super::model::{
    MUTATION_TAG_APPEND, MUTATION_TAG_DELETE_TEXT, MUTATION_TAG_INSERT_BEFORE,
    MUTATION_TAG_INSERT_TEXT, MUTATION_TAG_REMOVE, MUTATION_TAG_REMOVE_PROPERTY,
    MUTATION_TAG_REMOVE_STYLE, MUTATION_TAG_SET_PROPERTY, MUTATION_TAG_SET_STYLE,
    MUTATION_TAG_SET_STYLE_AUTHORING, MUTATION_TAG_SET_STYLE_AUTHORING_THEME, Mutation,
    MutationBatch,
};
use crate::{
    CURRENT_PROTOCOL_REVISION, CodecError, MAX_RECORDS, ProtocolError, ProtocolRevision, Revision,
    RevisionError,
};

impl MutationBatch {
    /// Validate and construct a batch. A commit is required and must be last.
    ///
    /// # Errors
    ///
    /// Returns an error when the revision or operations are invalid.
    pub fn new(
        revision: ProtocolRevision,
        operations: Vec<Mutation>,
    ) -> Result<Self, ProtocolError> {
        CURRENT_PROTOCOL_REVISION.require_compatible(revision)?;
        validate_operations(revision, &operations)?;
        Ok(Self { revision, operations })
    }
}

pub(super) fn validate_operations(
    revision: ProtocolRevision,
    operations: &[Mutation],
) -> Result<(), ProtocolError> {
    if operations.is_empty() {
        return Err(CodecError::EmptyBatch.into());
    }
    if operations.len() > usize_from_u32(MAX_RECORDS)? {
        return Err(crate::LimitError::Exceeded {
            kind: crate::LimitKind::Records,
            actual: u64::try_from(operations.len()).unwrap_or(u64::MAX),
            maximum: u64::from(MAX_RECORDS),
        }
        .into());
    }
    let mut commit_index = None;
    for (index, operation) in operations.iter().enumerate() {
        if matches!(operation, Mutation::SetStyleParameter { .. }) {
            require_style_parameter_revision(revision)?;
        }
        if matches!(operation, Mutation::SetStyleClasses { .. }) {
            require_style_classes_revision(revision)?;
        }
        if matches!(operation, Mutation::SetCustomPaint { .. }) {
            require_custom_paint_revision(revision)?;
        }
        match operation {
            Mutation::SetStyle {
                value: crate::PropertyValue::Gradient(_) | crate::PropertyValue::Shadow(_),
                ..
            } => require_rich_style_revision(revision)?,
            Mutation::SetProperty {
                value: crate::PropertyValue::Gradient(_) | crate::PropertyValue::Shadow(_),
                ..
            } => return Err(CodecError::InvalidOperation { tag: MUTATION_TAG_SET_PROPERTY }.into()),
            _ => {}
        }
        if matches!(
            operation,
            Mutation::SetStyleParameter {
                value: crate::StyleParameterValue::SemanticColor(
                    crate::StyleParameterSemanticColor::Ansi16(_)
                        | crate::StyleParameterSemanticColor::Ansi256(_)
                ),
                ..
            }
        ) {
            require_rich_style_revision(revision)?;
        }
        if matches!(
            operation,
            Mutation::SetStyleAuthoring { .. } | Mutation::SetStyleAuthoringTheme { .. }
        ) {
            require_style_authoring_revision(revision)?;
        }
        if matches!(
            operation,
            Mutation::RegisterPrograms { .. }
                | Mutation::AttachPrograms { .. }
                | Mutation::RetirePrograms { .. }
                | Mutation::SetThemeScope { .. }
                | Mutation::RemoveThemeScope { .. }
        ) {
            require_style_program_revision(revision)?;
        }
        validate_operation(operation)?;
        if matches!(operation, Mutation::Commit { .. }) {
            if commit_index.is_some() {
                return Err(CodecError::MultipleCommits { index }.into());
            }
            commit_index = Some(index);
        }
    }
    match commit_index {
        None => Err(CodecError::CommitMissing.into()),
        Some(index) if index + 1 != operations.len() => {
            Err(CodecError::CommitNotLast { index }.into())
        }
        Some(_) => Ok(()),
    }
}

fn validate_operation(operation: &Mutation) -> Result<(), ProtocolError> {
    let invalid = |tag| Err(CodecError::InvalidOperation { tag }.into());
    match operation {
        Mutation::Append { parent, child } if parent == child => invalid(MUTATION_TAG_APPEND),
        Mutation::Remove { parent, child } if parent == child => invalid(MUTATION_TAG_REMOVE),
        Mutation::InsertBefore { parent, child, before }
            if parent == child || parent == before || child == before =>
        {
            invalid(MUTATION_TAG_INSERT_BEFORE)
        }
        Mutation::SetProperty { name, .. } if name.is_empty() => invalid(MUTATION_TAG_SET_PROPERTY),
        Mutation::RemoveProperty { name, .. } if name.is_empty() => {
            invalid(MUTATION_TAG_REMOVE_PROPERTY)
        }
        Mutation::SetStyle { name, .. } if name.is_empty() => invalid(MUTATION_TAG_SET_STYLE),
        Mutation::RemoveStyle { name, .. } if name.is_empty() => invalid(MUTATION_TAG_REMOVE_STYLE),
        Mutation::InsertText { text, .. } if text.is_empty() => invalid(MUTATION_TAG_INSERT_TEXT),
        Mutation::DeleteText { length: 0, .. } => invalid(MUTATION_TAG_DELETE_TEXT),
        Mutation::SetStyleParameter { parameter, value } => {
            parameter.validate()?;
            value.validate()?;
            Ok(())
        }
        Mutation::SetStyleAuthoring { source, .. } => super::authoring::validate_kind(
            source.as_ref(),
            crate::StyleAuthoringKind::Node,
            MUTATION_TAG_SET_STYLE_AUTHORING,
        ),
        Mutation::SetStyleAuthoringTheme { source, light, ascii, .. } => {
            if source.is_none() && (*light || *ascii) {
                return invalid(MUTATION_TAG_SET_STYLE_AUTHORING_THEME);
            }
            super::authoring::validate_kind(
                source.as_ref(),
                crate::StyleAuthoringKind::Theme,
                MUTATION_TAG_SET_STYLE_AUTHORING_THEME,
            )
        }
        Mutation::SetCustomPaint { value, .. } => {
            if let Some(value) = value {
                value.validate()?;
            }
            Ok(())
        }
        Mutation::RegisterPrograms { .. }
        | Mutation::AttachPrograms { .. }
        | Mutation::RetirePrograms { .. }
        | Mutation::SetThemeScope { .. }
        | Mutation::RemoveThemeScope { .. } => super::programs::validate(operation),
        _ => Ok(()),
    }
}

pub(super) fn require_style_program_revision(
    revision: ProtocolRevision,
) -> Result<(), ProtocolError> {
    // Program operations ride the 0.7 wire; native slice manifest 0.16 names them.
    require_style_authoring_revision(revision)
}

pub(super) fn require_style_classes_revision(
    revision: ProtocolRevision,
) -> Result<(), ProtocolError> {
    if revision.minor() < 3 {
        return Err(RevisionError::Incompatible {
            supported: revision,
            requested: Revision::new(0, 3),
        }
        .into());
    }
    Ok(())
}

pub(super) fn require_style_parameter_revision(
    revision: ProtocolRevision,
) -> Result<(), ProtocolError> {
    if revision.minor() < 2 {
        return Err(RevisionError::Incompatible {
            supported: revision,
            requested: Revision::new(0, 2),
        }
        .into());
    }
    Ok(())
}

pub(super) fn require_custom_paint_revision(
    revision: ProtocolRevision,
) -> Result<(), ProtocolError> {
    if revision.minor() < 4 {
        return Err(RevisionError::Incompatible {
            supported: revision,
            requested: Revision::new(0, 4),
        }
        .into());
    }
    Ok(())
}

pub(super) fn require_style_authoring_revision(
    revision: ProtocolRevision,
) -> Result<(), ProtocolError> {
    if revision.minor() < 7 {
        return Err(RevisionError::Incompatible {
            supported: revision,
            requested: Revision::new(0, 7),
        }
        .into());
    }
    Ok(())
}

#[expect(clippy::map_err_ignore, reason = "the source adds nothing")]
pub(super) fn usize_from_u32(value: u32) -> Result<usize, ProtocolError> {
    usize::try_from(value).map_err(|_| CodecError::LengthOverflow.into())
}

pub(super) fn require_rich_style_revision(revision: ProtocolRevision) -> Result<(), ProtocolError> {
    if revision.minor() < 6 {
        return Err(RevisionError::Incompatible {
            supported: revision,
            requested: Revision::new(0, 6),
        }
        .into());
    }
    Ok(())
}
