//! Painting a detached subtree into rows of terminal text.

use sytui_protocol::PropertyValue;

use super::{
    Engine, EngineError, FramePipelineError, FramePipelineOptions, HostHandle, LayoutViewport,
};

const RESET: &str = "\x1b[0m";

impl Engine {
    /// Lay out the subtree of `handle` at `options.columns` with indefinite height and encode
    /// each row as terminal text: SGR styling and hyperlinks per `options`, one string per row,
    /// no cursor movement, every styled row closed with an SGR reset.
    ///
    /// The subtree is painted on a copy of the retained state; this engine, its layout and its
    /// frame baseline are left as they were, so a node held out of the live frame with the
    /// `detached` property paints here without ever joining it.
    ///
    /// # Errors
    ///
    /// Returns an error when `handle` is stale or the subtree cannot be laid out or encoded.
    pub fn paint_detached(
        &self,
        handle: HostHandle,
        options: &FramePipelineOptions,
    ) -> Result<Vec<String>, FramePipelineError> {
        let id = self.state.require_handle(handle).map_err(FramePipelineError::Engine)?;
        let mut copy = self.clone();
        {
            let node = copy
                .state
                .node_mut(id)
                .ok_or_else(|| EngineError::internal("validated node disappeared"))
                .map_err(FramePipelineError::Engine)?;
            node.properties.remove("detached");
            node.properties.insert("fitHeight".to_owned(), PropertyValue::Bool(true));
        }
        // Lift the subtree out: every other root, and what hangs off it, stays held out.
        let parent = copy.state.nodes.get(&id).and_then(|node| node.parent);
        if let Some(parent) = parent.and_then(|parent| copy.state.node_mut(parent)) {
            parent.children.retain(|child| *child != id);
        }
        if let Some(node) = copy.state.node_mut(id) {
            node.parent = None;
        }
        let held_out = std::mem::take(&mut copy.state.roots);
        copy.state.detached.extend(held_out.into_iter().filter(|root| *root != id));
        copy.state.detached.remove(&id);
        copy.state.roots = vec![id];
        // The rows are cell text: proportional pixel metrics would size boxes narrower than the
        // cells that fill them and clip what they hold.
        copy.set_pixel_text(false);
        copy.clear_all_dirty();
        copy.clear_layout_cache();
        copy.clear_intrinsic_measurements();
        copy.clear_render_cache();
        copy.reset_frame_baseline();
        let mut options = options.clone();
        options.ansi.full_frame = true;
        options.ansi.capabilities.cursor = false;
        options.ansi.capabilities.synchronized_output = false;
        copy.layout(LayoutViewport { columns: u32::from(options.columns), rows: 32_768 }).map_err(
            |error| FramePipelineError::Engine(EngineError::invalid_input(error.to_string())),
        )?;
        let frame = copy.commit_frame_with_options(options.clone())?;
        let rows = frame.screen().rows();
        let mut painted: Vec<String> =
            frame.ansi().as_str().split('\n').map(str::to_owned).take(rows).collect();
        painted.resize(rows, String::new());
        for row in &mut painted {
            if !row.contains('\x1b') {
                row.truncate(row.trim_end_matches(' ').len());
            } else if !options.ansi.plain_output && !row.ends_with(RESET) {
                row.push_str(RESET);
            }
        }
        Ok(painted)
    }
}
