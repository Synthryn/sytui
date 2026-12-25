//! Reads the `display start,display end,source start,source end;...` form of a text node's
//! source mapping.

use super::FramePipelineError;
use crate::{SourceMapRange, TextRunError};

pub(super) fn parse_source_map(value: &str) -> Result<Vec<SourceMapRange>, FramePipelineError> {
    if value.is_empty() {
        return Ok(Vec::new());
    }
    let mut ranges = Vec::new();
    for record in value.split(';') {
        let mut fields = record.split(',');
        let display_start = parse_source_offset(fields.next())?;
        let display_end = parse_source_offset(fields.next())?;
        let source_start = parse_source_offset(fields.next())?;
        let source_end = parse_source_offset(fields.next())?;
        if fields.next().is_some() {
            return Err(invalid_source_map_error());
        }
        ranges.push(SourceMapRange { display_start, display_end, source_start, source_end });
    }
    Ok(ranges)
}

fn parse_source_offset(value: Option<&str>) -> Result<usize, FramePipelineError> {
    let value = value.ok_or_else(invalid_source_map_error)?;
    if value.is_empty() || !value.bytes().all(|byte| byte.is_ascii_digit()) {
        return Err(invalid_source_map_error());
    }
    value.parse::<usize>().map_err(|_| invalid_source_map_error())
}

fn invalid_source_map_error() -> FramePipelineError {
    FramePipelineError::Text(TextRunError::InvalidSourceMap)
}
