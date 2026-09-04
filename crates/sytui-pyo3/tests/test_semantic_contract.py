from sytui_reconciler import (
    SEMANTIC_CONFORMANCE_FIXTURES,
    SEMANTIC_CONTRACT_REVISION,
    SEMANTIC_ROLE_POLICIES,
    SEMANTIC_ROLE_VALUES,
)


def test_generated_semantic_projection_matches_representative_contract():
    assert SEMANTIC_CONTRACT_REVISION == "0.4"
    assert set(SEMANTIC_ROLE_POLICIES) == set(SEMANTIC_ROLE_VALUES)
    assert len(SEMANTIC_CONFORMANCE_FIXTURES) >= 10

    fixture_ids = {fixture["id"] for fixture in SEMANTIC_CONFORMANCE_FIXTURES}
    for fixture in SEMANTIC_CONFORMANCE_FIXTURES:
        semantic = fixture["semantic"]
        policy = SEMANTIC_ROLE_POLICIES[semantic["role"]]
        assert semantic["name"].strip()
        assert policy["role"] == semantic["role"]
        primary = policy["primaryState"]
        if primary is not None:
            assert semantic["state"][primary] is not None
        assert set(semantic["relationships"]).issubset(fixture_ids)
        disclosure = fixture["disclosure"]
        assert disclosure["cell"] is True
        assert disclosure["nativeText"] is True
        assert disclosure["raster"] is True
