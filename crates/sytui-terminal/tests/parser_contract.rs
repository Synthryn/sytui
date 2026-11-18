use vte::{Params, Parser, Perform};

#[derive(Debug, Default, Eq, PartialEq)]
struct RecordingPerformer {
    printed: String,
    executed: Vec<u8>,
    csi: Vec<(Vec<Vec<u16>>, char)>,
}

impl Perform for RecordingPerformer {
    fn print(&mut self, character: char) {
        self.printed.push(character);
    }

    fn execute(&mut self, byte: u8) {
        self.executed.push(byte);
    }

    fn csi_dispatch(&mut self, params: &Params, _intermediates: &[u8], ignore: bool, action: char) {
        assert!(!ignore, "the contract fixture stays within parser bounds");
        self.csi.push((params.iter().map(<[u16]>::to_vec).collect(), action));
    }
}

#[test]
fn parser_preserves_split_utf8_and_escape_sequences() {
    let mut parser = Parser::new();
    let mut performer = RecordingPerformer::default();

    parser.advance(&mut performer, &"é\x1b[1;5D".as_bytes()[..2]);
    parser.advance(&mut performer, &"é\x1b[1;5D".as_bytes()[2..]);

    assert_eq!(performer.printed, "é");
    assert_eq!(performer.csi, vec![(vec![vec![1], vec![5]], 'D')]);
}

#[test]
fn parser_keeps_osc_storage_bounded_and_recovers_after_malformed_input() {
    let mut parser = Parser::<8>::new_with_size();
    let mut performer = RecordingPerformer::default();
    let long_osc = [b'X'; 64];

    parser.advance(&mut performer, b"\x1b]0;");
    parser.advance(&mut performer, &long_osc);
    parser.advance(&mut performer, b"\x07ok");

    assert_eq!(performer.printed, "ok");
}
