use super::model::{
    MAX_TERMINAL_ROUTE_HOPS, PlacementResidency, TerminalGraphicsCapabilities,
    TerminalRouteCapabilities, TerminalRouteError, TerminalRouteHop, TerminalRouteStack,
    TerminalScreenMode,
};
use super::selection::intersect_hops;
use crate::capabilities::TerminalCapabilities;

impl TerminalRouteStack {
    /// Construct a route stack after validating its bounded topology.
    ///
    /// # Errors
    ///
    /// Returns [`TerminalRouteError::Empty`] for an empty topology and
    /// [`TerminalRouteError::TooManyHops`] when the route exceeds the bound.
    pub fn new(
        session_generation: u64,
        hops: Vec<TerminalRouteHop>,
    ) -> Result<Self, TerminalRouteError> {
        validate_hops(&hops)?;
        let effective_capabilities = intersect_hops(&hops, session_generation);
        Ok(Self {
            session_generation,
            hops,
            effective_capabilities,
            placement_residency: None,
            screen_mode: TerminalScreenMode::default(),
        })
    }

    /// Return the active session generation.
    #[must_use]
    pub const fn session_generation(&self) -> u64 {
        self.session_generation
    }

    /// Return the route generation used by route-scoped evidence.
    #[must_use]
    pub const fn route_generation(&self) -> u64 {
        self.session_generation
    }

    /// Return the screen ownership mode selected for this route.
    #[must_use]
    pub const fn screen_mode(&self) -> TerminalScreenMode {
        self.screen_mode
    }

    /// Select a screen ownership mode without changing route evidence.
    #[must_use]
    pub const fn with_screen_mode(mut self, mode: TerminalScreenMode) -> Self {
        self.screen_mode = mode;
        self
    }

    /// Change screen ownership mode while retaining route evidence.
    pub const fn set_screen_mode(&mut self, mode: TerminalScreenMode) {
        self.screen_mode = mode;
    }

    /// Return the ordered route hops from the application toward the terminal.
    #[must_use]
    pub fn hops(&self) -> &[TerminalRouteHop] {
        &self.hops
    }

    /// Return the conservative capability intersection for this route.
    #[must_use]
    pub fn effective_capabilities(&self) -> TerminalRouteCapabilities {
        self.effective_capabilities.clone()
    }

    /// Return the current placement witness, if one has been admitted.
    #[must_use]
    pub const fn placement_residency(&self) -> Option<PlacementResidency> {
        self.placement_residency
    }

    /// Admit a placement for the current route generation.
    #[must_use]
    pub const fn admit_placement(&mut self) -> PlacementResidency {
        let residency = PlacementResidency::new(self.session_generation);
        self.placement_residency = Some(residency);
        residency
    }

    /// Replace the route and invalidate all route-scoped placement residency.
    ///
    /// Immutable application resources are not held by this stack and therefore
    /// are unaffected; only route-scoped placement state is discarded.
    ///
    /// # Errors
    ///
    /// Returns [`TerminalRouteError::StaleGeneration`] when the replacement
    /// generation is older than the active generation, or the relevant topology
    /// validation error.
    pub fn replace_route(
        &mut self,
        session_generation: u64,
        hops: Vec<TerminalRouteHop>,
    ) -> Result<bool, TerminalRouteError> {
        validate_hops(&hops)?;
        let changed_topology = hops != self.hops;
        if session_generation < self.session_generation
            || (session_generation == self.session_generation && changed_topology)
        {
            return Err(TerminalRouteError::StaleGeneration);
        }
        let changed = session_generation != self.session_generation || changed_topology;
        if changed {
            self.session_generation = session_generation;
            self.effective_capabilities = intersect_hops(&hops, session_generation);
            self.hops = hops;
            self.placement_residency = None;
        }
        Ok(changed)
    }

    /// Begin a new route generation, invalidating route-scoped placements.
    ///
    /// # Errors
    ///
    /// Returns the same validation errors as [`Self::replace_route`].
    pub fn begin_route(
        &mut self,
        session_generation: u64,
        hops: Vec<TerminalRouteHop>,
    ) -> Result<bool, TerminalRouteError> {
        self.replace_route(session_generation, hops)
    }

    /// Begin a new session generation, invalidating route-scoped placements.
    ///
    /// # Errors
    ///
    /// Returns the same validation errors as [`Self::replace_route`].
    pub fn begin_session(
        &mut self,
        session_generation: u64,
        hops: Vec<TerminalRouteHop>,
    ) -> Result<bool, TerminalRouteError> {
        self.replace_route(session_generation, hops)
    }

    /// Invalidate placement residency without changing immutable route data.
    pub fn invalidate_placements(&mut self) {
        self.placement_residency = None;
    }

    /// Return the effective cell-terminal capabilities without graphics.
    #[must_use]
    pub fn effective_terminal_capabilities(&self) -> TerminalCapabilities {
        self.effective_capabilities.terminal_capabilities()
    }

    /// Return the effective graphics capabilities for this route.
    #[must_use]
    pub fn effective_graphics_capabilities(&self) -> TerminalGraphicsCapabilities {
        self.effective_capabilities.graphics.clone()
    }

    /// Return the effective safe intersection for this route.
    #[must_use]
    pub fn safe_intersection(&self) -> TerminalRouteCapabilities {
        self.effective_capabilities.clone()
    }
}
fn validate_hops(hops: &[TerminalRouteHop]) -> Result<(), TerminalRouteError> {
    if hops.is_empty() {
        return Err(TerminalRouteError::Empty);
    }
    if hops.len() > MAX_TERMINAL_ROUTE_HOPS {
        return Err(TerminalRouteError::TooManyHops);
    }
    Ok(())
}
