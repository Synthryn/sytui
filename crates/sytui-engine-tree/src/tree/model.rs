//! The engine: construction, policy and revision accessors over the retained state.

#[cfg(feature = "unsent-mutations")]
use super::StyleDynamicClassCompiler;
use super::{
    BTreeMap, BTreeSet, Engine, EngineError, EngineResult, EngineState, HandleArena, HitTestIndex,
    HostHandle, IntrinsicMeasurementCache, IntrinsicMeasurementLimits, InvalidationRevision,
    LayoutCache, Limits, MAX_HIT_REGIONS, NodeId, RenderCache, SessionId, StyleCacheContext,
    StyleCatalog, StyleProgram, StyleProgramId, StyleTheme,
};

impl Default for EngineState {
    fn default() -> Self {
        Self::new(Limits::default(), crate::MAX_LAYOUT_NODES)
    }
}

impl Engine {
    /// Creates an empty engine with the default retained-node policy.
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    /// Creates an empty engine with explicit retained-tree bounds.
    #[must_use]
    pub fn with_limits(limits: Limits) -> Self {
        Self {
            state: EngineState::new(limits, limits.max_records() as usize),
            text_fonts: std::rc::Rc::default(),
            raster_cache: std::rc::Rc::default(),
            text_frames: std::rc::Rc::default(),
            diagnostics: crate::FrameDiagnostics::default(),
        }
    }

    /// Register one already-compiled style program for parameter mutations.
    ///
    /// # Errors
    ///
    /// Returns an error when the program was compiled against another catalog,
    /// is already registered, or the program registry is full.
    pub fn register_style_program(
        &mut self,
        catalog: &StyleCatalog,
        program: StyleProgram,
    ) -> EngineResult<StyleProgramId> {
        self.state.register_style_program(catalog, program)
    }

    /// Return one registered style program for read-only inspection.
    pub fn style_program(&self, program: StyleProgramId) -> Option<&StyleProgram> {
        self.state.style_programs.get(&program)
    }

    /// Official Tailwind programs, attachments and theme scopes of this engine.
    pub fn programs(&self) -> &crate::ProgramStore {
        &self.state.programs
    }

    /// Drain the nodes whose attached programs or theme scope variables changed.
    pub fn take_dirty_program_nodes(
        &mut self,
    ) -> std::collections::BTreeSet<sytui_protocol::NodeId> {
        self.state.programs.take_dirty()
    }

    /// Publish the root-level evidence of program conditions for the next batch.
    pub fn set_program_environment(&mut self, environment: crate::ProgramEnvironment) {
        self.state.program_eval.environment = environment;
    }

    /// Publish the clock reading, in microseconds on one monotonic origin, that transitions
    /// and animations are evaluated at by the next batch.
    pub fn set_motion_clock(&mut self, now_micros: u64) {
        self.state.program_eval.motion.now_micros = now_micros;
    }

    /// Pace the frames of playing transitions, animations and scroll glides at `micros`, for a
    /// slow route.
    pub fn set_motion_frame_micros(&mut self, micros: u64) {
        self.state.program_eval.motion.set_frame_micros(micros);
        self.state.scroll_feel.set_frame_micros(micros);
    }

    /// A frame showing the last batch has been drawn at `now_micros`: the transitions it shows
    /// first start their clocks here.
    pub fn motion_frame_drawn(&mut self, now_micros: u64) {
        self.state.program_eval.motion.frame_drawn(now_micros);
    }

    /// The nodes marked `data-exiting` whose transitions are over, or never started.
    #[must_use]
    pub fn settled_exits(&self) -> Vec<NodeId> {
        let motion = &self.state.program_eval.motion;
        self.state.exiting.iter().copied().filter(|id| !motion.transitioning(*id)).collect()
    }

    /// Say whether frames are drawn as cells, which paces fades and loops down.
    pub fn set_motion_cell_frames(&mut self, cells: bool) {
        self.state.program_eval.motion.set_cell_frames(cells);
    }

    #[cfg(test)]
    pub(crate) fn program_eval(&mut self) -> &mut crate::ProgramEval {
        &mut self.state.program_eval
    }

    /// Microseconds until the next frame a transition, animation or scroll glide needs; `None`
    /// when nothing visible plays, so the host schedules no work. `visible` says whether a node
    /// shows on screen in the solved layout; an animation nobody can see does not wake the host.
    #[must_use]
    pub fn motion_wake_delay_micros(&self, visible: impl Fn(NodeId) -> bool) -> Option<u64> {
        let scroll = self.state.scroll_feel.wake_delay_micros();
        // A box waiting to be removed keeps its clock wherever it is, and one that a transform
        // shows is not where layout has it.
        let seen = |id| {
            visible(id) || self.state.exiting.contains(&id) || self.state.brought_in.contains(&id)
        };
        match (self.state.program_eval.motion.wake_delay(seen), scroll) {
            (Some(style), Some(scroll)) => Some(style.min(scroll)),
            (style, scroll) => style.or(scroll),
        }
    }

    /// The scroll feel of this engine: wheel policy, glides and the recent container.
    pub fn scroll_feel(&mut self) -> &mut crate::ScrollFeel {
        &mut self.state.scroll_feel
    }

    /// The rows to write on each scrollbar thumb so it matches the solved scroll state of its
    /// container; empty when no thumb exists or every one is already right.
    #[must_use]
    pub fn scroll_thumb_edits(&self, layout: &crate::LayoutResult) -> Vec<crate::ScrollThumbEdit> {
        crate::scroll_thumb::thumb_edits(
            &self.state.nodes,
            &self.state.scroll_links,
            &layout.placements,
        )
    }

    /// Changes whenever a restyle changed what a pointer can hit, so hit regions built before
    /// it are stale.
    #[must_use]
    pub fn hit_style_revision(&self) -> u64 {
        self.state.hit_style_revision
    }

    /// Whether a scroll glide is still moving something, so the next commit must solve.
    #[must_use]
    pub fn scroll_feel_is_active(&self) -> bool {
        self.state.scroll_feel.is_active()
    }

    /// Runs `commands` over the solved `layout` and returns the offsets to set at once, at the
    /// motion clock's reading.
    pub fn run_scroll_commands(
        &mut self,
        commands: &[crate::ScrollCommand],
        layout: &crate::LayoutResult,
        reduced_motion: bool,
    ) -> Vec<crate::ScrollOffsetRequest> {
        let now = self.state.program_eval.motion.now_micros;
        self.state.scroll_feel.run(commands, &layout.placements, reduced_motion, now)
    }

    /// The root of the innermost overlay that holds the node `id`; `None` in the page.
    #[must_use]
    pub fn overlay_around(&self, id: u64) -> Option<u64> {
        Some(self.state.overlay_around(NodeId::new(id).ok()?)?.get())
    }

    /// Remember where the containers of `requests` stand in the solved `layout`, for
    /// [`Self::reclaim_scroll_positions`]; the first place of a commit counts.
    pub fn note_scroll_origins(
        &mut self,
        requests: &[crate::ScrollOffsetRequest],
        layout: &crate::LayoutResult,
    ) {
        for request in requests {
            let placement = layout.placements.of_node(request.container);
            let (Some(placement), Ok(node)) = (placement, NodeId::new(request.container)) else {
                continue;
            };
            let offset = match request.axis {
                crate::ScrollAxis::Rows => placement.scroll_offset.rows,
                crate::ScrollAxis::Columns => placement.scroll_offset.columns,
            };
            let port = (node, request.generation, request.axis);
            self.state.scroll_origins.entry(port).or_insert(offset);
        }
    }

    /// Where snapping containers come to rest in the solved `layout`: those in `ports`, which
    /// the host itself scrolled, and those whose boxes the layout moved.
    pub fn rest_scrolled(
        &mut self,
        ports: &[(u64, crate::ScrollAxis)],
        layout: &crate::LayoutResult,
    ) -> Vec<crate::ScrollOffsetRequest> {
        self.state.scroll_feel.rest(ports, &layout.placements)
    }

    /// Remember where snapping containers stand in the `layout` a commit ends with.
    pub fn note_scroll_standing(&mut self, layout: &crate::LayoutResult) {
        self.state.scroll_feel.note_standing(&layout.placements);
    }

    /// Turns a focus reveal already applied into glides; false when it stays as made.
    pub fn glide_scroll_reveal(
        &mut self,
        moves: &[crate::ScrollRevealMove],
        reduced_motion: bool,
    ) -> bool {
        let now = self.state.program_eval.motion.now_micros;
        self.state.scroll_feel.glide_reveal(moves, reduced_motion, now)
    }

    /// One step of every scroll glide over the solved `layout` at the motion clock's reading.
    pub fn step_scroll_glides(
        &mut self,
        layout: &crate::LayoutResult,
        reduced_motion: bool,
    ) -> Vec<crate::ScrollOffsetRequest> {
        let now = self.state.program_eval.motion.now_micros;
        self.state.scroll_feel.step(&layout.placements, reduced_motion, now)
    }

    /// Drain the nodes whose picture did not decode, once per node and source.
    pub fn take_image_failures(&mut self) -> Vec<sytui_protocol::NodeId> {
        self.state.decoded_images.take_failures()
    }

    /// Drain style diagnostics raised since the last drain, once per `(program, code)`.
    pub fn take_style_diagnostics(&mut self) -> Vec<crate::StyleDiagnostic> {
        std::mem::take(&mut self.state.program_eval.diagnostics)
    }

    /// Work counters of the official program evaluator.
    pub fn program_style_stats(&self) -> crate::ProgramStyleStats {
        self.state.program_eval.stats
    }

    /// Returns whether the engine has no retained nodes.
    pub fn is_empty(&self) -> bool {
        self.state.nodes.is_empty()
    }

    /// Returns the number of retained nodes.
    pub fn node_count(&self) -> usize {
        self.state.nodes.len()
    }

    /// Returns the session currently owning this tree.
    pub const fn session(&self) -> Option<SessionId> {
        self.state.session
    }

    /// Returns the most recently accepted transaction, if any.
    pub const fn last_transaction(&self) -> Option<sytui_protocol::TransactionId> {
        self.state.last_transaction
    }

    /// Returns the bounded committed revision of retained invalidation state.
    pub const fn revision(&self) -> InvalidationRevision {
        self.state.revision
    }

    /// Set the retained invalidation revision directly.
    pub fn set_revision_for_test(&mut self, revision: InvalidationRevision) {
        self.state.revision = revision;
    }
}

impl EngineState {
    /// The cell size that resolves lengths, the same on both routes; `None` keeps the 8x16
    /// fallback.
    pub(crate) fn layout_cell(&self) -> Option<crate::PixelDimensions> {
        self.cell_pixel_metrics.or(self.reported_cell)
    }

    /// What layout counts lengths in: fractions of a device pixel where pixels draw all of it
    /// and the host asked for them, cells everywhere else.
    pub(crate) fn layout_units(&self) -> crate::LayoutUnits {
        self.display_font_cell()
            .filter(|_| self.layout_grid == super::LayoutGrid::Pixels)
            .map_or(crate::LayoutUnits::CELL, crate::LayoutUnits::pixels)
    }

    /// The device cell the display fonts lay text out on; `None` where cells draw all text.
    pub(crate) fn display_font_cell(&self) -> Option<crate::PixelDimensions> {
        self.cell_pixel_metrics.filter(|_| self.pixel_text)
    }

    pub(super) fn new(limits: Limits, retained_node_limit: usize) -> Self {
        let max_hit_regions = retained_node_limit.min(MAX_HIT_REGIONS);
        Self {
            limits,
            retained_node_limit,
            session: None,
            handles: None,
            nodes: super::node_map::NodeMap::default(),
            roots: Vec::new(),
            detached: BTreeSet::new(),
            hit_test: HitTestIndex::with_max_regions(max_hit_regions),
            unhittable: Vec::new(),
            intrinsic_measurements: IntrinsicMeasurementCache::unvalidated(
                IntrinsicMeasurementLimits::default(),
            ),
            layout_cache: LayoutCache::new(),
            pending_scroll_intents: BTreeSet::new(),
            layout_revision: 0,
            last_callback: None,
            cell_pixel_metrics: None,
            reported_cell: None,
            default_colors: [None; 2],
            pixel_text: true,
            layout_grid: super::LayoutGrid::Cells,
            frame_route: super::FrameRoute::Graphics,
            text_sizing: super::TextSizing::Off,
            render_cache: RenderCache::default(),
            last_composite: None,
            last_graphics: None,
            brought_in: BTreeSet::new(),
            native_text_sources: super::native_text_cache::NativeTextSourceCache::default(),
            decoded_images: crate::retained_render::image_producer::ImageCache::default(),
            last_transaction: None,
            revision: 0,
            style_programs: BTreeMap::new(),
            programs: crate::ProgramStore::default(),
            program_eval: crate::ProgramEval::default(),
            resolved_styles: std::rc::Rc::default(),
            scroll_feel: crate::ScrollFeel::default(),
            scroll_origins: BTreeMap::new(),
            scroll_links: std::collections::BTreeSet::new(),
            exiting: std::collections::BTreeSet::new(),
            #[cfg(feature = "unsent-mutations")]
            style_compiler: crate::canonical_style_catalog()
                .ok()
                .map(StyleDynamicClassCompiler::new),
            style_cache_context: StyleCacheContext::new(),
            style_evidence: super::style_evidence::StyleEvidence::default(),
            style_context_changed: false,
            style_state_changed: false,
            hit_style_revision: 0,
            translated: None,
            style_theme: StyleTheme::tailwind_palette(),
            style_capture: None,
            #[cfg(feature = "unsent-mutations")]
            authoring: crate::StyleAuthoringState::default(),
            #[cfg(feature = "unsent-mutations")]
            custom_paint_registry: crate::CustomPaintRegistry::new(),
        }
    }

    pub(super) fn retained_node_limit(&self) -> usize {
        self.retained_node_limit
    }

    pub(super) fn ensure_capacity(&self) -> EngineResult<()> {
        let limit = self.retained_node_limit();
        if self.nodes.len() >= limit {
            let count = self.nodes.len().saturating_add(1);
            return Err(EngineError::new(
                crate::EngineErrorKind::NodeLimitExceeded { limit, count },
                format!("retained tree node limit {limit} exceeded: count {count}"),
            ));
        }
        Ok(())
    }

    pub(super) fn check_or_set_session(&mut self, session: SessionId) -> EngineResult<()> {
        if let Some(current) = self.session {
            if current != session {
                return Err(EngineError::invalid_state("mutation belongs to another session"));
            }
        } else {
            self.session = Some(session);
            self.handles = Some(HandleArena::new(session));
        }
        Ok(())
    }

    pub(super) fn check_session(&self, handle: HostHandle) -> EngineResult<()> {
        match self.session {
            Some(session) if session != handle.session() => {
                Err(EngineError::invalid_state("mutation belongs to another session"))
            }
            None => Err(EngineError::invalid_state("retained tree has no session")),
            Some(_) => Ok(()),
        }
    }

    pub(super) fn require_handle(&self, handle: HostHandle) -> EngineResult<NodeId> {
        self.check_session(handle)?;
        let node = self
            .nodes
            .get(&handle.node())
            .ok_or_else(|| EngineError::invalid_state("retained node does not exist"))?;
        if node.handle.generation() != handle.generation() {
            return Err(EngineError::invalid_state("retained node generation is stale"));
        }
        self.handles
            .as_ref()
            .ok_or_else(|| EngineError::internal("retained handle arena disappeared"))?
            .validate(handle)?;
        Ok(handle.node())
    }

    /// [`Self::require_handle`] for a bulk pass: a retained node whose generation matches the
    /// handle holds a live arena slot, so the arena is not asked again.
    pub(super) fn require_live_handle(&self, handle: HostHandle) -> EngineResult<NodeId> {
        self.check_session(handle)?;
        let node = self
            .nodes
            .get(&handle.node())
            .ok_or_else(|| EngineError::invalid_state("retained node does not exist"))?;
        if node.handle.generation() != handle.generation() {
            return Err(EngineError::invalid_state("retained node generation is stale"));
        }
        Ok(handle.node())
    }

    pub(super) fn admit_new_handle(&mut self, handle: HostHandle) -> EngineResult<()> {
        self.handles
            .as_mut()
            .ok_or_else(|| EngineError::internal("retained handle arena disappeared"))?
            .register(handle)
    }

    /// # Errors
    ///
    /// Returns an `EngineError` when an argument is invalid or an admission budget is exceeded.
    pub fn reserve_host_handle(&mut self, session: SessionId) -> EngineResult<HostHandle> {
        self.check_or_set_session(session)?;
        self.handles
            .as_mut()
            .ok_or_else(|| EngineError::internal("retained handle arena disappeared"))?
            .reserve()
    }

    /// # Errors
    ///
    /// Returns an `EngineError` when an argument is invalid or an admission budget is exceeded.
    pub fn abandon_host_handles(
        &mut self,
        session: SessionId,
        handles: &[HostHandle],
    ) -> EngineResult<()> {
        if self.session != Some(session) {
            return Err(EngineError::invalid_state("mutation belongs to another session"));
        }
        let arena = self
            .handles
            .as_mut()
            .ok_or_else(|| EngineError::internal("retained handle arena disappeared"))?;
        let mut first_error = None;
        for handle in handles {
            if let Err(error) = arena.abandon_reservation(*handle)
                && first_error.is_none()
            {
                first_error = Some(error);
            }
        }
        first_error.map_or(Ok(()), Err)
    }
}
