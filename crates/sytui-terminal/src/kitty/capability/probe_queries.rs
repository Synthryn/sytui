/// Build a complete bounded KGP + DA query for a positive wire id.
#[must_use] pub fn kitty_probe_query(id: KittyQueryId) -> Vec<u8> {
    KittyGraphicsProbe::encode_query(id)
}

/// Build a complete bounded KGP + DA query with an explicit reply policy.
#[must_use]
pub fn kitty_probe_query_with_reply_policy(
    id: KittyQueryId,
    reply_policy: KittyReplyPolicy,
) -> Vec<u8> {
    KittyGraphicsProbe::encode_query_with_reply_policy(id, reply_policy)
}

/// Build a complete bounded KGP + DA query for one raw pixel encoding.
///
/// Unsupported encodings return an empty vector; callers that need a typed
/// error should use [`KittyGraphicsProbe::with_encoding`] first.
#[must_use]
pub fn kitty_probe_query_for_encoding(id: KittyQueryId, encoding: GraphicsEncoding) -> Vec<u8> {
    KittyGraphicsProbe::encode_query_for_encoding(id, encoding)
}

/// Build only the KGP APC query for a positive wire id.
#[must_use] pub fn kitty_graphics_query(id: KittyQueryId) -> Vec<u8> {
    let mut query = Vec::with_capacity(DEFAULT_KITTY_QUERY_BYTES);
    query.extend_from_slice(b"\x1b_Gi=");
    query.extend_from_slice(id.get().to_string().as_bytes());
    query.extend_from_slice(b",s=1,v=1,a=q,t=d,f=24;AAAA\x1b\\");
    query
}

fn validate_probe_encoding(encoding: GraphicsEncoding) -> Result<(), KittyProbeError> {
    if matches!(encoding, GraphicsEncoding::RawRgb | GraphicsEncoding::RawRgba) {
        Ok(())
    } else {
        Err(KittyProbeError::UnsupportedEncoding { encoding })
    }
}
