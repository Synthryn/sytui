//! Canonical component ordering and immutable metadata projection.

use super::model::ComponentCatalogueMetadata;

mod a_c;
mod d_g;
mod h_p;
mod p_r;
mod s_s;
mod t_w;

const PARTS: &[&[ComponentCatalogueMetadata]] =
    &[a_c::ENTRIES, d_g::ENTRIES, h_p::ENTRIES, p_r::ENTRIES, s_s::ENTRIES, t_w::ENTRIES];
const CATALOGUE_LEN: usize = PARTS[0].len()
    + PARTS[1].len()
    + PARTS[2].len()
    + PARTS[3].len()
    + PARTS[4].len()
    + PARTS[5].len();

static COMPONENT_CATALOGUE_VALUES: [ComponentCatalogueMetadata; CATALOGUE_LEN] = [
    a_c::ENTRIES[0],
    a_c::ENTRIES[1],
    a_c::ENTRIES[2],
    a_c::ENTRIES[3],
    a_c::ENTRIES[4],
    a_c::ENTRIES[5],
    a_c::ENTRIES[6],
    a_c::ENTRIES[7],
    a_c::ENTRIES[8],
    a_c::ENTRIES[9],
    a_c::ENTRIES[10],
    a_c::ENTRIES[11],
    a_c::ENTRIES[12],
    a_c::ENTRIES[13],
    a_c::ENTRIES[14],
    a_c::ENTRIES[15],
    a_c::ENTRIES[16],
    a_c::ENTRIES[17],
    a_c::ENTRIES[18],
    a_c::ENTRIES[19],
    a_c::ENTRIES[20],
    a_c::ENTRIES[21],
    d_g::ENTRIES[0],
    d_g::ENTRIES[1],
    d_g::ENTRIES[2],
    d_g::ENTRIES[3],
    d_g::ENTRIES[4],
    d_g::ENTRIES[5],
    d_g::ENTRIES[6],
    d_g::ENTRIES[7],
    d_g::ENTRIES[8],
    d_g::ENTRIES[9],
    d_g::ENTRIES[10],
    d_g::ENTRIES[11],
    d_g::ENTRIES[12],
    d_g::ENTRIES[13],
    h_p::ENTRIES[0],
    h_p::ENTRIES[1],
    h_p::ENTRIES[2],
    h_p::ENTRIES[3],
    h_p::ENTRIES[4],
    h_p::ENTRIES[5],
    h_p::ENTRIES[6],
    h_p::ENTRIES[7],
    h_p::ENTRIES[8],
    h_p::ENTRIES[9],
    h_p::ENTRIES[10],
    h_p::ENTRIES[11],
    h_p::ENTRIES[12],
    h_p::ENTRIES[13],
    h_p::ENTRIES[14],
    h_p::ENTRIES[15],
    p_r::ENTRIES[0],
    p_r::ENTRIES[1],
    p_r::ENTRIES[2],
    p_r::ENTRIES[3],
    p_r::ENTRIES[4],
    p_r::ENTRIES[5],
    p_r::ENTRIES[6],
    p_r::ENTRIES[7],
    p_r::ENTRIES[8],
    p_r::ENTRIES[9],
    p_r::ENTRIES[10],
    p_r::ENTRIES[11],
    p_r::ENTRIES[12],
    p_r::ENTRIES[13],
    p_r::ENTRIES[14],
    p_r::ENTRIES[15],
    s_s::ENTRIES[0],
    s_s::ENTRIES[1],
    s_s::ENTRIES[2],
    s_s::ENTRIES[3],
    s_s::ENTRIES[4],
    s_s::ENTRIES[5],
    s_s::ENTRIES[6],
    s_s::ENTRIES[7],
    s_s::ENTRIES[8],
    s_s::ENTRIES[9],
    s_s::ENTRIES[10],
    s_s::ENTRIES[11],
    t_w::ENTRIES[0],
    t_w::ENTRIES[1],
    t_w::ENTRIES[2],
    t_w::ENTRIES[3],
    t_w::ENTRIES[4],
    t_w::ENTRIES[5],
    t_w::ENTRIES[6],
    t_w::ENTRIES[7],
    t_w::ENTRIES[8],
    t_w::ENTRIES[9],
    t_w::ENTRIES[10],
    t_w::ENTRIES[11],
    t_w::ENTRIES[12],
    t_w::ENTRIES[13],
    t_w::ENTRIES[14],
    t_w::ENTRIES[15],
    t_w::ENTRIES[16],
];

/// Canonical component metadata in ascending name order.
pub const COMPONENT_CATALOGUE: &[ComponentCatalogueMetadata] = &COMPONENT_CATALOGUE_VALUES;
