//! Immutable pixel bytes held together by everything that reads one picture.

use std::{
    ops::{Deref, Range},
    sync::Arc,
};

/// Immutable bytes of one picture, or a run of them.
///
/// The raster cache, the frame, the terminal's tiles and its upload ledger all hold the same
/// buffer: a clone and a [`Self::part`] copy nothing. A part keeps the whole buffer alive, so it
/// should not outlive the picture it was cut from by much.
#[derive(Clone, Debug)]
pub struct SharedPixels {
    // A `Vec` in the `Arc` takes over the buffer a surface was painted into; `Arc<[u8]>` would
    // copy it once to put the counts in front.
    bytes: Arc<Vec<u8>>,
    range: Range<usize>,
}

impl SharedPixels {
    /// The bytes of `range` in the same buffer, or `None` when it reaches outside of these bytes.
    #[must_use]
    pub fn part(&self, range: Range<usize>) -> Option<Self> {
        self.get(range.clone())?;
        let start = self.range.start;
        Some(Self { bytes: Arc::clone(&self.bytes), range: start + range.start..start + range.end })
    }

    /// Whether both are the same bytes of the same buffer, which needs no reading.
    #[must_use]
    pub fn is_same_buffer(&self, other: &Self) -> bool {
        Arc::ptr_eq(&self.bytes, &other.bytes) && self.range == other.range
    }
}

impl Deref for SharedPixels {
    type Target = [u8];

    fn deref(&self) -> &[u8] {
        &self.bytes[self.range.clone()]
    }
}

/// An unchanged picture is usually compared with itself, so the buffer is looked at first.
impl PartialEq for SharedPixels {
    fn eq(&self, other: &Self) -> bool {
        self.is_same_buffer(other) || **self == **other
    }
}

impl Eq for SharedPixels {}

impl From<Vec<u8>> for SharedPixels {
    fn from(bytes: Vec<u8>) -> Self {
        Self { range: 0..bytes.len(), bytes: Arc::new(bytes) }
    }
}

impl From<&[u8]> for SharedPixels {
    fn from(bytes: &[u8]) -> Self {
        bytes.to_vec().into()
    }
}

impl<const N: usize> From<&[u8; N]> for SharedPixels {
    fn from(bytes: &[u8; N]) -> Self {
        bytes.as_slice().into()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_buffer_and_its_parts_stay_where_they_were_painted() {
        let painted = vec![1, 2, 3, 4, 5, 6, 7, 8];
        let address = painted.as_ptr();
        let pixels = SharedPixels::from(painted);
        assert_eq!(pixels.as_ptr(), address);
        let part = pixels.part(2..7).and_then(|part| part.part(1..4)).expect("inside");
        assert_eq!(*part, [4, 5, 6]);
        assert_eq!(part.as_ptr(), pixels[3..].as_ptr());
        assert_eq!(part.part(1..4), None, "a part of a part ends where that part does");
    }

    #[test]
    fn equality_is_of_the_bytes_and_identity_of_the_buffer() {
        let pixels = SharedPixels::from(vec![7; 8]);
        let copy = SharedPixels::from(vec![7; 8]);
        let (first, second) = (pixels.part(0..4), pixels.part(4..8));
        assert_eq!(pixels, copy);
        assert!(!pixels.is_same_buffer(&copy));
        assert_eq!(first, second, "different runs of one buffer can hold the same bytes");
        assert!(!first.expect("inside").is_same_buffer(&second.expect("inside")));
        assert_ne!(pixels, SharedPixels::from(vec![8; 8]));
    }
}
