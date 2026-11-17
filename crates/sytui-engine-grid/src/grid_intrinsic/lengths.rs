use super::{
    GridIntrinsicConstraints, GridIntrinsicContribution, GridIntrinsicError, GridIntrinsicItem,
    GridTrack, MAX_GRID_NESTING, MAX_GRID_TRACKS, StyleLength,
};

#[derive(Clone, Debug)]
pub(super) struct ExpandedTrack {
    pub(super) length: StyleLength,
}

pub(super) fn expand_tracks(
    tracks: &[GridTrack],
) -> Result<Vec<ExpandedTrack>, GridIntrinsicError> {
    if tracks.is_empty() {
        return Err(GridIntrinsicError::invalid("grid track list must not be empty"));
    }
    if tracks.len() > MAX_GRID_TRACKS {
        return Err(GridIntrinsicError::limit(format!(
            "grid track list exceeds maximum {MAX_GRID_TRACKS} tracks"
        )));
    }
    let mut expanded = Vec::new();
    for track in tracks {
        expand_track(track, 0, &mut expanded)?;
    }
    if expanded.len() > MAX_GRID_TRACKS {
        return Err(GridIntrinsicError::limit(format!(
            "grid expanded track list exceeds maximum {MAX_GRID_TRACKS} tracks"
        )));
    }
    Ok(expanded)
}

fn expand_track(
    track: &GridTrack,
    depth: usize,
    output: &mut Vec<ExpandedTrack>,
) -> Result<(), GridIntrinsicError> {
    match track {
        GridTrack::Size(length) => {
            output.push(ExpandedTrack { length: length.clone() });
            Ok(())
        }
        GridTrack::Repeat { count, tracks } => {
            if *count == 0 || *count > MAX_GRID_TRACKS {
                return Err(GridIntrinsicError::limit(format!(
                    "grid repeat count must be in 1..={MAX_GRID_TRACKS}"
                )));
            }
            if tracks.is_empty() {
                return Err(GridIntrinsicError::invalid("grid repeat fragment must not be empty"));
            }
            if depth > MAX_GRID_NESTING {
                return Err(GridIntrinsicError::limit(format!(
                    "grid repeat nesting exceeds maximum {MAX_GRID_NESTING}"
                )));
            }
            for _ in 0..*count {
                for nested in tracks {
                    expand_track(nested, depth.saturating_add(1), output)?;
                    if output.len() > MAX_GRID_TRACKS {
                        return Err(GridIntrinsicError::limit(format!(
                            "grid expanded track list exceeds maximum {MAX_GRID_TRACKS} tracks"
                        )));
                    }
                }
            }
            Ok(())
        }
    }
}

pub(super) fn map_items(
    expanded: &[ExpandedTrack],
    items: &[GridIntrinsicItem],
) -> Result<Vec<Option<GridIntrinsicItem>>, GridIntrinsicError> {
    if items.is_empty() {
        return Ok(vec![None; expanded.len()]);
    }
    if !items.is_empty() && items.len() != expanded.len() {
        return Err(GridIntrinsicError::invalid(
            "grid intrinsic item list must be empty or match expanded tracks",
        ));
    }
    Ok(items.iter().copied().map(Some).collect())
}

pub(super) fn validate_item(item: GridIntrinsicItem) -> Result<(), GridIntrinsicError> {
    if item.id == 0 {
        return Err(GridIntrinsicError::invalid("grid intrinsic item IDs must be non-zero"));
    }
    if item.generation == 0 {
        return Err(GridIntrinsicError::invalid(
            "grid intrinsic item generations must be non-zero",
        ));
    }
    Ok(())
}

pub(super) fn validate_constraints(
    constraints: GridIntrinsicConstraints,
    max_dimension: u32,
) -> Result<(), GridIntrinsicError> {
    if constraints.width > max_dimension || constraints.height > max_dimension {
        return Err(GridIntrinsicError::limit(format!(
            "grid intrinsic constraints exceed maximum {max_dimension}"
        )));
    }
    Ok(())
}

#[derive(Clone, Copy)]
enum IntrinsicEdge {
    Minimum,
    Maximum,
}

pub(super) fn resolve_length(
    length: &StyleLength,
    contribution: GridIntrinsicContribution,
) -> Result<StyleLength, GridIntrinsicError> {
    match length {
        StyleLength::Layout(crate::LayoutLength::Auto) => Ok(StyleLength::minmax(
            StyleLength::cells(contribution.min_content.width),
            StyleLength::cells(contribution.max_content.width),
        )),
        StyleLength::MinMax { minimum, maximum } => Ok(StyleLength::minmax(
            resolve_length_at(minimum, contribution, IntrinsicEdge::Minimum)?,
            resolve_length_at(maximum, contribution, IntrinsicEdge::Maximum)?,
        )),
        _ => Ok(length.clone()),
    }
}

pub(super) fn depends_on_auto(length: &StyleLength) -> bool {
    match length {
        StyleLength::Layout(crate::LayoutLength::Auto) => true,
        StyleLength::MinMax { minimum, maximum } => {
            depends_on_auto(minimum) || depends_on_auto(maximum)
        }
        _ => false,
    }
}

fn resolve_length_at(
    length: &StyleLength,
    contribution: GridIntrinsicContribution,
    edge: IntrinsicEdge,
) -> Result<StyleLength, GridIntrinsicError> {
    match length {
        StyleLength::Layout(crate::LayoutLength::Auto) => {
            let width = match edge {
                IntrinsicEdge::Minimum => contribution.min_content.width,
                IntrinsicEdge::Maximum => contribution.max_content.width,
            };
            Ok(StyleLength::cells(width))
        }
        StyleLength::MinMax { minimum, maximum } => Ok(StyleLength::minmax(
            resolve_length_at(minimum, contribution, IntrinsicEdge::Minimum)?,
            resolve_length_at(maximum, contribution, IntrinsicEdge::Maximum)?,
        )),
        _ => Ok(length.clone()),
    }
}
