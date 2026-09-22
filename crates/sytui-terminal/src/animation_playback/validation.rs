use sytui_engine::StyleRouteKind;

use crate::{AnimationLoop, TransferRoute};

use super::model::AnimationPlaybackOptions;

pub(super) const fn route_kind_contradicts(
    route: TransferRoute,
    route_kind: StyleRouteKind,
) -> bool {
    match route_kind {
        StyleRouteKind::Unknown | StyleRouteKind::BandwidthConstrained => false,
        StyleRouteKind::Local => !matches!(route, TransferRoute::Local),
        StyleRouteKind::Ssh => !matches!(route, TransferRoute::Ssh),
        StyleRouteKind::Remote
        | StyleRouteKind::Mosh
        | StyleRouteKind::Tmux
        | StyleRouteKind::Zellij
        | StyleRouteKind::Conpty
        | StyleRouteKind::Nested => matches!(route, TransferRoute::Local),
    }
}

pub(super) fn terminal_cache_requested(options: &AnimationPlaybackOptions) -> bool {
    options.cache.as_ref().is_some_and(|cache| {
        cache.expected_frame_count() > 0
            && cache.loop_mode() == AnimationLoop::Repeat
            && cache.image_dimensions().is_some()
            && cache.image_hash().is_some()
    })
}

pub(super) fn cache_loop_is_incompatible(options: &AnimationPlaybackOptions) -> bool {
    options.cache.as_ref().is_some_and(|cache| cache.loop_mode() != AnimationLoop::Repeat)
}
