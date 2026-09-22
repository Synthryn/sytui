use crate::{KittyAnimationError, KittyAnimationLowerer, ProbeGeneration};

/// Transactional bridge between scheduler requests and Kitty lowering.
#[derive(Clone, Debug)]
pub struct KittyAnimationPlaybackBridge {
    pub(super) lowerer: KittyAnimationLowerer,
    pub(super) generation: ProbeGeneration,
}

impl KittyAnimationPlaybackBridge {
    /// Construct a bridge for one session with an unknown route label.
    #[must_use]
    pub fn new(session_generation: u64) -> Self {
        Self::for_generation(
            ProbeGeneration::new(session_generation, "unknown")
                .unwrap_or_else(|_| ProbeGeneration::default()),
        )
    }

    /// Construct a bridge for a complete session/route generation.
    #[must_use]
    pub fn for_generation(generation: ProbeGeneration) -> Self {
        Self { lowerer: KittyAnimationLowerer::new(generation.session()), generation }
    }

    /// Return the generation owning this bridge.
    #[must_use]
    pub const fn generation(&self) -> &ProbeGeneration {
        &self.generation
    }

    /// Return the lowerer owned by this bridge.
    #[must_use]
    pub const fn lowerer(&self) -> &KittyAnimationLowerer {
        &self.lowerer
    }

    /// Return the number of retained scheduler frame mappings.
    #[must_use]
    pub fn frame_count(&self) -> usize {
        self.lowerer.frame_count()
    }

    /// Return whether terminal-owned graphics state is retained.
    #[must_use]
    pub fn has_state(&self) -> bool {
        self.lowerer.resource_count() != 0 || self.lowerer.residency_count() != 0
    }

    /// Publish a candidate after its envelope was successfully delivered.
    ///
    /// # Errors
    ///
    /// Returns [`KittyAnimationError::StaleCandidate`] for a candidate prepared
    /// from an older bridge revision or generation.
    pub fn commit(&mut self, candidate: Self) -> Result<(), KittyAnimationError> {
        if candidate.generation != self.generation
            && candidate.lowerer.session_generation() < self.lowerer.session_generation()
        {
            return Err(KittyAnimationError::StaleCandidate);
        }
        if candidate.lowerer.revision == self.lowerer.revision {
            if candidate.generation == self.generation {
                return Ok(());
            }
            return Err(KittyAnimationError::StaleCandidate);
        }
        self.lowerer.commit(candidate.lowerer)?;
        self.generation = candidate.generation;
        Ok(())
    }
}
