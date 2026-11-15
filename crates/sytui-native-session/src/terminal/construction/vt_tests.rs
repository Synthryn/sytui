use super::vt_controls_allowed;

#[test]
fn dumb_or_missing_term_never_admits_vt_controls() {
    assert!(!vt_controls_allowed(None));
    assert!(!vt_controls_allowed(Some("dumb")));
    assert!(!vt_controls_allowed(Some(" DUMB ")));
    assert!(vt_controls_allowed(Some("xterm-kitty")));
}
