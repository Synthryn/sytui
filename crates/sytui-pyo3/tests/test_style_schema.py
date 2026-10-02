import json
import re
import unittest
from pathlib import Path

from sytui_reconciler import (
    Reconciler,
    ReconcilerError,
    STYLE_CANONICAL_SCHEMA,
    STYLE_GLYPH_SCHEMA,
    STYLE_INTERACTION_SCHEMA,
    STYLE_LAYOUT_SCHEMA,
    STYLE_PAINT_SCHEMA,
    STYLE_SCHEMA_SOURCE,
    view,
)


class StyleSchemaTests(unittest.TestCase):
    def test_generated_schema_matches_canonical_style_entries(self):
        root = Path(__file__).resolve().parents[3]
        catalog = json.loads(
            (root / "spec/sytui/styleir-layout-catalog.json").read_text(encoding="utf-8")
        )
        actual = {
            entry["name"]: entry
            for entries in STYLE_CANONICAL_SCHEMA.values()
            for entry in entries
            if "id" in entry
        }
        expected = {
            entry["name"]: compact_entry(entry)
            for entry in catalog["entries"]
            if entry.get("access") == "authorable"
            and entry.get("support") == "accepted"
            and entry["name"] in actual
        }
        self.assertEqual(actual, expected)
        self.assertEqual(STYLE_SCHEMA_SOURCE["manifestDigest"], catalog["manifestDigest"])

    def test_generated_projection_exposes_canonical_enum_values(self):
        self.assertEqual(STYLE_LAYOUT_SCHEMA["direction"]["enumValues"], ["column", "row"])
        self.assertEqual(
            STYLE_LAYOUT_SCHEMA["justify"]["enumValues"],
            ["center", "end", "space-around", "space-between", "space-evenly", "start"],
        )
        self.assertEqual(
            STYLE_LAYOUT_SCHEMA["overflow"]["enumValues"],
            ["clip", "hidden", "scroll", "visible"],
        )
        self.assertEqual(
            STYLE_PAINT_SCHEMA["emphasis"]["enumValues"],
            ["bold", "dim", "inverse", "italic", "underline"],
        )
        self.assertEqual(STYLE_INTERACTION_SCHEMA["pointerEvents"]["enumValues"], ["auto", "none"])
        self.assertEqual(STYLE_GLYPH_SCHEMA["glyphProfile"]["enumValues"], ["ascii", "unicode"])

    def test_native_catalog_shares_the_generated_contract_identity(self):
        root = Path(__file__).resolve().parents[3]
        catalog = json.loads(
            (root / "spec/sytui/styleir-layout-catalog.json").read_text(encoding="utf-8")
        )
        rust_source = (root / "crates/sytui-engine/src/style_catalog/constants.rs").read_text(
            encoding="utf-8"
        )
        self.assertRegex(
            rust_source,
            rf"STYLE_CATALOG_MANIFEST_DIGEST: &str =\s*\"{catalog['manifestDigest']}\"",
        )
        for entry in catalog["entries"]:
            if entry["name"] not in {
                canonical["name"]
                for entries in STYLE_CANONICAL_SCHEMA.values()
                for canonical in entries
                if "id" in canonical
            }:
                continue
            self.assertIn('(%d, "%s")' % (entry["id"], entry["name"]), rust_source)

    def test_public_projection_mutation_cannot_change_admission(self):
        metadata = STYLE_LAYOUT_SCHEMA["direction"]
        original_property = metadata["property"]
        original_kind = metadata["valueKind"]
        original_values = list(metadata["enumValues"])
        try:
            metadata["property"] = "missing"
            metadata["valueKind"] = "text"
            metadata["enumValues"] = ["diagonal"]

            with self.assertRaisesRegex(ReconcilerError, "must be one of"):
                Reconciler(session_id=7).reconcile(
                    view(style={"layout": {"direction": "diagonal"}})
                )
            result = Reconciler(session_id=7).reconcile(
                view(style={"layout": {"direction": "row"}})
            )
            self.assertEqual(result.operations[1]["name"], "direction")
        finally:
            metadata["property"] = original_property
            metadata["valueKind"] = original_kind
            metadata["enumValues"] = original_values


def compact_entry(entry):
    result = {
        "id": entry["id"],
        "name": entry["name"],
        "family": entry["family"],
        "valueKind": entry["valueKind"],
    }
    schema = entry.get("schema", {})
    if "values" in schema:
        result["enumValues"] = schema["values"]
    elif entry["valueKind"] == "length":
        result["bounds"] = [schema["maxFixed"], schema["maxPercent"], schema["maxFlexWeight"]]
    elif entry["valueKind"] == "integer":
        result["bounds"] = [schema["min"], schema["max"]]
    elif entry["valueKind"] == "fixed-point":
        result["bounds"] = [schema["scale"], schema["minRaw"], schema["maxRaw"]]
    elif entry["valueKind"] == "text":
        result["maxBytes"] = schema["maxBytes"]
    return result
