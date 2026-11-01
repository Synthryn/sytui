import json
from pathlib import Path
import unittest

from sytui_reconciler import Handle, ReconcilerError
from sytui_reconciler.reconciler import _encode_batch


class RichPaintWireTests(unittest.TestCase):
    def test_gradient_shadow_and_none_match_native_vectors(self):
        manifest = json.loads((Path(__file__).resolve().parents[3] / "spec/sytui/native-slice-manifest.json").read_text())
        vectors = {entry["id"]: bytes.fromhex(entry["hex"]) for entry in manifest["vectors"]}
        cases = (
            ("mutation-gradient", "gradient", {"stops": [{"position": 0, "color": {"kind": "ansi16", "index": 12}}, {"position": 10000, "color": {"kind": "ansi256", "index": 200}}]}),
            ("mutation-gradient-none", "gradient", None),
            ("mutation-shadow", "shadow", {"offset": {"x": -1, "y": 2}, "blurRadius": 3, "spread": 4, "color": {"kind": "rgba", "red": 1, "green": 2, "blue": 3, "alpha": 4}}),
            ("mutation-shadow-none", "shadow", None),
        )
        for identifier, kind, value in cases:
            with self.subTest(identifier=identifier):
                self.assertEqual(_encode_batch((
                    {"kind": "set-style", "handle": Handle(1, 1, 1), "name": kind, "value": {"kind": kind, "value": value}},
                    {"kind": "commit", "transaction": 1},
                )), vectors[identifier])

    def test_bounds_and_rich_property_refusal(self):
        cases = (
            ("gradient", {"stops": []}),
            ("gradient", {"stops": [{"position": 0, "color": {"kind": "default"}}] * 257}),
            ("gradient", {"stops": [{"position": 1, "color": {"kind": "default"}}, {"position": 0, "color": {"kind": "default"}}]}),
            ("gradient", {"stops": [{"position": True, "color": {"kind": "default"}}]}),
            ("gradient", {"stops": [{"position": 0, "color": {"kind": "ansi16", "index": 16}}]}),
            ("shadow", {"offset": {"x": -32769, "y": 0}, "blurRadius": 0, "spread": 0, "color": {"kind": "default"}}),
        )
        for kind, value in cases:
            with self.subTest(kind=kind, value=value):
                with self.assertRaises(ReconcilerError):
                    _encode_batch(({"kind": "set-style", "handle": Handle(1, 1, 1), "name": kind, "value": {"kind": kind, "value": value}}, {"kind": "commit", "transaction": 1}))
        with self.assertRaises(ReconcilerError):
            _encode_batch(({"kind": "set-property", "handle": Handle(1, 1, 1), "name": "gradient", "value": {"kind": "gradient", "value": None}}, {"kind": "commit", "transaction": 1}))
