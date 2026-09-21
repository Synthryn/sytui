use super::break_data_ranges_0::LINE_BREAK_RANGES_0;
use super::break_data_ranges_1::LINE_BREAK_RANGES_1;
use super::break_data_ranges_2::LINE_BREAK_RANGES_2;
use super::break_types::BreakClass;

pub(super) const MARK_CATEGORY_RANGES: &[(u32, u32)] = &[
    (3633, 3633),
    (3636, 3642),
    (3655, 3662),
    (3761, 3761),
    (3764, 3772),
    (3784, 3790),
    (4139, 4158),
    (4182, 4185),
    (4190, 4192),
    (4194, 4196),
    (4199, 4205),
    (4209, 4212),
    (4226, 4237),
    (4239, 4239),
    (4250, 4253),
    (6068, 6099),
    (6109, 6109),
    (6741, 6750),
    (6752, 6780),
    (43493, 43493),
    (43643, 43645),
    (43696, 43696),
    (43698, 43700),
    (43703, 43704),
    (43710, 43711),
    (43713, 43713),
    (71453, 71467),
];

pub(super) const EAST_ASIAN_BREAK_RANGES: &[(u32, u32)] = &[
    (9001, 9001),
    (12296, 12296),
    (12298, 12298),
    (12300, 12300),
    (12302, 12302),
    (12304, 12304),
    (12308, 12308),
    (12310, 12310),
    (12312, 12312),
    (12314, 12314),
    (12317, 12317),
    (65047, 65047),
    (65077, 65077),
    (65079, 65079),
    (65081, 65081),
    (65083, 65083),
    (65085, 65085),
    (65087, 65087),
    (65089, 65089),
    (65091, 65091),
    (65095, 65095),
    (65113, 65113),
    (65115, 65115),
    (65117, 65117),
    (65288, 65288),
    (65339, 65339),
    (65371, 65371),
    (65375, 65375),
    (65378, 65378),
];

pub(super) const QUOTE_PI_RANGES: &[(u32, u32)] = &[
    (171, 171),
    (8216, 8216),
    (8219, 8220),
    (8223, 8223),
    (8249, 8249),
    (11778, 11778),
    (11780, 11780),
    (11785, 11785),
    (11788, 11788),
    (11804, 11804),
    (11808, 11808),
];

pub(super) const QUOTE_PF_RANGES: &[(u32, u32)] = &[
    (187, 187),
    (8217, 8217),
    (8221, 8221),
    (8250, 8250),
    (11779, 11779),
    (11781, 11781),
    (11786, 11786),
    (11789, 11789),
    (11805, 11805),
    (11809, 11809),
];

pub(super) fn line_break_class_for_code_point(code_point: u32) -> BreakClass {
    let ranges = if code_point <= LINE_BREAK_RANGES_0.last().map_or(0, |range| range.1) {
        LINE_BREAK_RANGES_0
    } else if code_point <= LINE_BREAK_RANGES_1.last().map_or(0, |range| range.1) {
        LINE_BREAK_RANGES_1
    } else {
        LINE_BREAK_RANGES_2
    };
    let mut low = 0;
    let mut high = ranges.len();
    while low < high {
        let middle = low + (high - low) / 2;
        let (start, end, value) = ranges[middle];
        if code_point < start {
            high = middle;
        } else if code_point > end {
            low = middle + 1;
        } else {
            return value;
        }
    }
    BreakClass::AL
}
