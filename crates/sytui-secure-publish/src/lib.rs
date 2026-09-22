//! Private descriptor-bound filesystem operations shared by the bundle CLI and
//! the Node-API retirement seam.

#[cfg(any(target_os = "macos", target_os = "linux"))]
mod retirement_posix;

#[cfg(all(feature = "cleanup-journal", any(target_os = "macos", target_os = "linux")))]
mod cleanup_journal;

#[cfg(all(feature = "cleanup-journal", any(target_os = "macos", target_os = "linux")))]
pub use cleanup_journal::{
    CleanupJournalOutcome, CleanupJournalResult, CleanupJournalTransaction, CleanupStageKind,
    begin_cleanup_journal, ensure_private_runtime_journal_root, private_runtime_journal_root,
};

/// A directory or entry identity captured from `stat(2)`.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct ExpectedIdentity {
    pub device: u64,
    pub inode: u64,
}

/// The result of one identity-bound, no-replace retirement attempt.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum RetirementOutcome {
    /// The source entry was moved into the requested stage.
    Retired { device: u64, inode: u64 },
    /// A previously retired regular entry was removed from its attested parent.
    Removed { device: u64, inode: u64 },
    /// The source entry was already absent.
    Missing,
    /// The filesystem condition may be retried without changing authority.
    Retryable,
    /// The final name matched, but POSIX cannot unlink it by identity safely.
    Preserved,
    /// An attested path or destination was occupied by a different entry.
    Conflict { device: Option<u64>, inode: Option<u64> },
    /// The host does not provide the required no-replace primitive.
    Unsupported,
}

/// Remove one attested regular entry through its retained parent descriptor.
/// POSIX has no unlink-by-inode primitive, so a final-check name is reported as
/// preserved for durable manual recovery; authority and transient failures remain
/// retryable. The parent and root must be descriptor authorities
/// (`/proc/self/fd/N` on Linux or a canonical path re-attested on macOS).
pub fn remove_attested_entry(
    parent: &std::path::Path,
    name: &str,
    identity: ExpectedIdentity,
    links: u64,
    parent_identity: ExpectedIdentity,
    authority_root: &std::path::Path,
    root_identity: ExpectedIdentity,
) -> RetirementOutcome {
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    {
        retirement_posix::remove_attested_entry(
            parent,
            name,
            identity,
            links,
            parent_identity,
            authority_root,
            root_identity,
        )
    }
    #[cfg(not(any(target_os = "macos", target_os = "linux")))]
    {
        let _ = (parent, name, identity, links, parent_identity, authority_root, root_identity);
        RetirementOutcome::Unsupported
    }
}

/// Move one attested entry into an attested stage without replacing a raced
/// destination. The source and stage paths must identify retained directory
/// descriptors (`/proc/self/fd/N` on Linux or `/dev/fd/N` on macOS).
#[expect(
    clippy::too_many_arguments,
    reason = "The private descriptor seam carries both directory authorities and entry identities."
)]
pub fn retire(
    source_parent: &std::path::Path,
    source_name: &str,
    source_identity: ExpectedIdentity,
    stage_parent: &std::path::Path,
    stage_name: &str,
    parent_identity: ExpectedIdentity,
    stage_identity: ExpectedIdentity,
    authority_root: &std::path::Path,
    root_identity: ExpectedIdentity,
) -> RetirementOutcome {
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    {
        retirement_posix::retire(
            source_parent,
            source_name,
            source_identity,
            stage_parent,
            stage_name,
            parent_identity,
            stage_identity,
            authority_root,
            root_identity,
        )
    }
    #[cfg(not(any(target_os = "macos", target_os = "linux")))]
    {
        let _ = (
            source_parent,
            source_name,
            source_identity,
            stage_parent,
            stage_name,
            parent_identity,
            stage_identity,
            authority_root,
            root_identity,
        );
        RetirementOutcome::Unsupported
    }
}
