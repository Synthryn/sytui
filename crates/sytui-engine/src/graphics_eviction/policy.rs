use super::model::{
    GraphicsEvictionError, GraphicsEvictionManager, GraphicsEvictionResult, GraphicsResourceReclaim,
};
use crate::{GraphicsBudget, GraphicsBudgetError};

/// Default number of reconciliations for which an unused resource stays warm.
pub const DEFAULT_GRAPHICS_EVICTION_GRACE_FRAMES: u64 = 2;
/// Maximum configurable grace window for a graphics resource.
pub const MAX_GRAPHICS_EVICTION_GRACE_FRAMES: u64 = 1_024;
/// Bounded grace policy for hidden graphics resources.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct GraphicsEvictionPolicy {
    pub(super) grace_frames: u64,
}

impl GraphicsEvictionPolicy {
    /// Construct a policy with an explicit grace window. Zero is valid.
    ///
    /// # Errors
    ///
    /// Returns an error when `grace_frames` exceeds the engine bound.
    pub const fn new(grace_frames: u64) -> Result<Self, GraphicsEvictionError> {
        if grace_frames > MAX_GRAPHICS_EVICTION_GRACE_FRAMES {
            return Err(GraphicsEvictionError::InvalidGrace {
                actual: grace_frames,
                maximum: MAX_GRAPHICS_EVICTION_GRACE_FRAMES,
            });
        }
        Ok(Self { grace_frames })
    }

    /// Return the number of warm reconciliations.
    #[must_use]
    pub const fn grace_frames(self) -> u64 {
        self.grace_frames
    }
}

impl Default for GraphicsEvictionPolicy {
    fn default() -> Self {
        Self { grace_frames: DEFAULT_GRAPHICS_EVICTION_GRACE_FRAMES }
    }
}

impl GraphicsEvictionManager {
    /// Construct an empty manager under `budget`.
    ///
    /// # Errors
    ///
    /// Returns an error when `budget` is invalid.
    pub fn new(budget: GraphicsBudget) -> Result<Self, GraphicsEvictionError> {
        Self::with_policy(budget, GraphicsEvictionPolicy::default())
    }

    /// Construct an empty manager with a grace policy.
    ///
    /// # Errors
    ///
    /// Returns an error when `budget` or `policy` is invalid.
    pub fn with_policy(
        budget: GraphicsBudget,
        policy: GraphicsEvictionPolicy,
    ) -> Result<Self, GraphicsEvictionError> {
        budget.validate()?;
        GraphicsEvictionPolicy::new(policy.grace_frames)?;
        Ok(Self { budget, policy, ..Self::default() })
    }
}
impl GraphicsEvictionManager {
    pub(super) fn enforce_budget(
        &mut self,
        result: &mut GraphicsEvictionResult,
    ) -> Result<(), GraphicsEvictionError> {
        let mut bytes = self.resident_bytes_checked()?;
        let over_budget = |resources: usize, bytes: usize, budget: GraphicsBudget| {
            resources > budget.max_resources
                || resources > budget.max_surfaces
                || bytes > budget.max_decoded_bytes
        };
        let mut candidates = self
            .resources
            .iter()
            .filter_map(|(identity, entry)| {
                let visible = entry.explicit_visible || self.placement_uses_resource(*identity);
                (!visible && entry.references == 0).then_some((
                    *identity,
                    entry.last_used,
                    entry.hidden_since,
                ))
            })
            .collect::<Vec<_>>();
        // Oldest hidden content wins; the complete identity is the tie-breaker.
        candidates.sort_by_key(|(identity, last_used, hidden_since)| {
            (hidden_since.unwrap_or(*last_used), *last_used, *identity)
        });
        let mut index = 0;
        loop {
            let pressure = over_budget(self.resources.len(), bytes, self.budget);
            let Some((identity, _, hidden_since)) = candidates.get(index).copied() else {
                if !pressure {
                    break;
                }
                if self.resources.len() > self.budget.max_resources {
                    return Err(GraphicsEvictionError::Budget(
                        GraphicsBudgetError::ResourceLimitExceeded {
                            actual: self.resources.len(),
                            maximum: self.budget.max_resources,
                        },
                    ));
                }
                if self.resources.len() > self.budget.max_surfaces {
                    return Err(GraphicsEvictionError::Budget(
                        GraphicsBudgetError::SurfaceLimitExceeded {
                            actual: self.resources.len(),
                            maximum: self.budget.max_surfaces,
                        },
                    ));
                }
                return Err(GraphicsEvictionError::Budget(
                    GraphicsBudgetError::DecodedBytesLimitExceeded {
                        actual: bytes,
                        maximum: self.budget.max_decoded_bytes,
                    },
                ));
            };
            let expired = hidden_since.is_some_and(|hidden| {
                self.epoch.checked_sub(hidden).is_some_and(|age| age >= self.policy.grace_frames)
            });
            if !pressure && !expired {
                break;
            }
            index += 1;
            let Some(entry) = self.resources.remove(&identity) else { continue };
            bytes = bytes.checked_sub(entry.bytes).ok_or(GraphicsEvictionError::Budget(
                GraphicsBudgetError::ArithmeticOverflow {
                    operation: crate::GraphicsBudgetArithmetic::AggregateDecodedBytes,
                },
            ))?;
            result.resource_reclaims.push(GraphicsResourceReclaim {
                token: result.token,
                resource: identity,
                bytes: entry.bytes,
            });
        }
        Ok(())
    }

    pub(super) fn resident_bytes_checked(&self) -> Result<usize, GraphicsEvictionError> {
        self.resources.values().try_fold(0_usize, |bytes, entry| {
            bytes.checked_add(entry.bytes).ok_or({
                GraphicsEvictionError::Budget(GraphicsBudgetError::ArithmeticOverflow {
                    operation: crate::GraphicsBudgetArithmetic::AggregateDecodedBytes,
                })
            })
        })
    }
}
