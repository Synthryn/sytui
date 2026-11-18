use core::{fmt, num::NonZeroU64};

use crate::{ValueError, ValueKind};

macro_rules! non_zero_id {
    ($name:ident, $kind:ident, $docs:literal) => {
        #[doc = $docs]
        #[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
        pub struct $name(NonZeroU64);

        impl $name {
            /// Construct a non-zero identifier.
            ///
            /// # Errors
            ///
            /// Returns an error when `value` is zero.
            pub const fn new(value: u64) -> Result<Self, ValueError> {
                match NonZeroU64::new(value) {
                    Some(value) => Ok(Self(value)),
                    None => Err(ValueError::Zero { kind: ValueKind::$kind }),
                }
            }

            /// The raw value.
            #[must_use]
            pub const fn get(self) -> u64 {
                self.0.get()
            }
        }

        impl From<NonZeroU64> for $name {
            fn from(value: NonZeroU64) -> Self {
                Self(value)
            }
        }
    };
}

non_zero_id!(SessionId, SessionId, "An opaque native session identifier.");
non_zero_id!(NodeId, NodeId, "An opaque retained host-node identifier.");
non_zero_id!(NodeGeneration, NodeGeneration, "A host-node generation for stale-handle checks.");
non_zero_id!(TransactionId, TransactionId, "An opaque mutation transaction identifier.");
non_zero_id!(CallbackToken, CallbackToken, "An opaque TypeScript callback token.");
non_zero_id!(EventSequence, EventSequence, "A monotonically increasing event sequence.");
non_zero_id!(PointerId, PointerId, "An opaque host pointer/contact identifier.");

/// An opaque host handle tied to one session and node generation.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct HostHandle {
    session: SessionId,
    node: NodeId,
    generation: NodeGeneration,
}

impl HostHandle {
    /// A handle from its parts.
    #[must_use]
    pub const fn new(session: SessionId, node: NodeId, generation: NodeGeneration) -> Self {
        Self { session, node, generation }
    }

    /// The owning session.
    #[must_use]
    pub const fn session(self) -> SessionId {
        self.session
    }

    /// Return the identifier of the referenced node.
    #[must_use]
    pub const fn node(self) -> NodeId {
        self.node
    }

    /// The node generation.
    #[must_use]
    pub const fn generation(self) -> NodeGeneration {
        self.generation
    }
}

impl fmt::Display for HostHandle {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}:{}:{}", self.session.get(), self.node.get(), self.generation.get())
    }
}

#[cfg(test)]
mod tests {
    use alloc::string::ToString;

    use super::*;

    #[test]
    fn host_handle_preserves_session_and_generation_identity() {
        let handle = HostHandle::new(
            SessionId::new(3).expect("session"),
            NodeId::new(7).expect("node"),
            NodeGeneration::new(2).expect("generation"),
        );

        assert_eq!(handle.session().get(), 3);
        assert_eq!(handle.node().get(), 7);
        assert_eq!(handle.generation().get(), 2);
        assert_eq!(handle.to_string(), "3:7:2");
    }
}
