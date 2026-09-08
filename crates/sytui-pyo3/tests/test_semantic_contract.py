import unittest

from sytui_reconciler import (
    SEMANTIC_CONFORMANCE_FIXTURES,
    SEMANTIC_CONTRACT_REVISION,
    SEMANTIC_ROLE_POLICIES,
    SEMANTIC_ROLE_VALUES,
)


class SemanticContractTests(unittest.TestCase):
    def test_generated_semantic_projection_matches_representative_contract(self):
        self.assertEqual(SEMANTIC_CONTRACT_REVISION, "0.4")
        self.assertEqual(set(SEMANTIC_ROLE_POLICIES), set(SEMANTIC_ROLE_VALUES))
        self.assertGreaterEqual(len(SEMANTIC_CONFORMANCE_FIXTURES), 10)

        fixture_ids = {fixture["id"] for fixture in SEMANTIC_CONFORMANCE_FIXTURES}
        for fixture in SEMANTIC_CONFORMANCE_FIXTURES:
            semantic = fixture["semantic"]
            policy = SEMANTIC_ROLE_POLICIES[semantic["role"]]
            self.assertTrue(semantic["name"].strip())
            self.assertEqual(policy["role"], semantic["role"])
            primary = policy["primaryState"]
            if primary is not None:
                self.assertIsNotNone(semantic["state"][primary])
            self.assertTrue(set(semantic["relationships"]).issubset(fixture_ids))
            disclosure = fixture["disclosure"]
            self.assertIs(disclosure["cell"], True)
            self.assertIs(disclosure["nativeText"], True)
            self.assertIs(disclosure["raster"], True)
