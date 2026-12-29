//! Zlib compression that can be abandoned between strides of its input.

use miniz_oxide::deflate::core::{
    CompressorOxide, TDEFLFlush, TDEFLStatus, compress, create_comp_flags_from_zip_params,
};

use super::payload::KittyPayloadError;

/// Bytes hashed or compressed between two looks at a stop request.
pub(crate) const INTERRUPT_STRIDE_BYTES: usize = 16 * 1024;

/// The compression level for `bytes`, judged by how the first stride shrinks at level 1. Less
/// than a stride is too little to matter.
fn level_for(bytes: &[u8]) -> i32 {
    let Some(sample) = bytes.get(..INTERRUPT_STRIDE_BYTES) else { return 6 };
    let packed = miniz_oxide::deflate::compress_to_vec_zlib(sample, 1).len();
    if packed > sample.len() / 8 * 7 { 1 } else { 6 }
}

/// The zlib stream of `bytes`: the same bytes as
/// `miniz_oxide::deflate::compress_to_vec_zlib(bytes, level)`, level 6, or level 1 when the first
/// stride hardly shrinks, since a higher level only costs time there. `stop` is asked before every
/// [`INTERRUPT_STRIDE_BYTES`] of input, and the answer is `None` once it says yes.
///
/// # Errors
///
/// Returns [`KittyPayloadError::CompressionMalformed`] when the compressor reports a state it
/// documents as a bug.
pub(super) fn zlib_until(
    bytes: &[u8],
    stop: &mut dyn FnMut() -> bool,
) -> Result<Option<Vec<u8>>, KittyPayloadError> {
    const BUG: KittyPayloadError = KittyPayloadError::CompressionMalformed;
    let mut compressor =
        CompressorOxide::new(create_comp_flags_from_zip_params(level_for(bytes), 1, 0));
    let mut output = vec![0; (bytes.len() / 2).max(2)];
    let (mut read, mut written) = (0_usize, 0_usize);
    loop {
        if stop() {
            return Ok(None);
        }
        let end = bytes.len().min(read.saturating_add(INTERRUPT_STRIDE_BYTES));
        let flush = if end == bytes.len() { TDEFLFlush::Finish } else { TDEFLFlush::None };
        let (status, consumed, produced) = compress(
            &mut compressor,
            bytes.get(read..end).ok_or(BUG)?,
            output.get_mut(written..).ok_or(BUG)?,
            flush,
        );
        read += consumed;
        written += produced;
        match status {
            TDEFLStatus::Done => {
                output.truncate(written);
                return Ok(Some(output));
            }
            TDEFLStatus::Okay => {
                if output.len().saturating_sub(written) < 30 {
                    output.resize(output.len() * 2, 0);
                }
            }
            _ => return Err(BUG),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use sytui_engine::SaturatingFrom;

    fn noise(len: usize) -> Vec<u8> {
        let mut state = 0x2545_f491_u32;
        (0..len)
            .map(|_| {
                state = state.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
                (state >> 24) as u8
            })
            .collect()
    }

    #[test]
    fn a_stream_compressed_in_strides_is_the_bytes_of_one_compressed_whole() {
        let gradient: Vec<u8> = (0..5 * INTERRUPT_STRIDE_BYTES + 7)
            .map(|index| u8::saturating_from(index / 97))
            .collect();
        for bytes in [Vec::new(), vec![7; 3], vec![200; 3 * INTERRUPT_STRIDE_BYTES], gradient] {
            assert_eq!(
                zlib_until(&bytes, &mut || false),
                Ok(Some(miniz_oxide::deflate::compress_to_vec_zlib(&bytes, 6))),
                "{} bytes",
                bytes.len()
            );
        }
    }

    #[test]
    fn data_that_hardly_shrinks_is_compressed_at_level_one() {
        let bytes = noise(4 * INTERRUPT_STRIDE_BYTES + 1);
        assert_eq!(
            zlib_until(&bytes, &mut || false),
            Ok(Some(miniz_oxide::deflate::compress_to_vec_zlib(&bytes, 1))),
        );
    }

    #[test]
    fn a_stop_is_asked_before_every_stride_and_ends_the_stream() {
        let bytes = noise(4 * INTERRUPT_STRIDE_BYTES);
        let mut asked = 0;
        let whole = zlib_until(&bytes, &mut || {
            asked += 1;
            false
        });
        assert!(matches!(whole, Ok(Some(_))));
        assert!(asked >= 4, "asked {asked} times over four strides");

        let mut asked = 0;
        let stopped = zlib_until(&bytes, &mut || {
            asked += 1;
            asked == 2
        });
        assert_eq!(stopped, Ok(None));
        assert_eq!(asked, 2, "nothing is compressed after the stop");
    }
}
