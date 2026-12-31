import scheduled_chart_scan


def test_full_scan_covers_each_mode_and_each_batch(monkeypatch):
    chart_modes = {
        "daily_top_100": ("Daily Top 100", "daily"),
        "top_songs": ("Top Songs", "songs"),
    }
    regions_by_mode = {
        "daily_top_100": [("Global", "global", {}), ("US", "us", {})],
        "top_songs": [("US", "us", {}), ("KR", "kr", {})],
    }
    batches = []
    saved = []
    monkeypatch.setattr(scheduled_chart_scan.os, "environ", {"DATABASE_URL": "test"})
    monkeypatch.setattr(scheduled_chart_scan.tracker_routes, "CHART_MODES", chart_modes)
    monkeypatch.setattr(
        scheduled_chart_scan.tracker_store, "list_shared_items", lambda: [{"id": "item"}]
    )
    monkeypatch.setattr(
        scheduled_chart_scan.tracker_routes,
        "_chart_scan_regions",
        lambda mode: regions_by_mode[mode],
    )

    def scan_batch(items, offset, limit, chart_mode, scan_id):
        batches.append((chart_mode, offset, limit, scan_id))
        return ({
            "matches": [{"region": regions_by_mode[chart_mode][offset][0]}],
            "scanned_regions": 1,
            "failed_regions": [],
        }, None)

    monkeypatch.setattr(scheduled_chart_scan.tracker_routes, "_scan_shared_batch", scan_batch)
    monkeypatch.setattr(
        scheduled_chart_scan.tracker_store,
        "save_shared_chart_matches",
        lambda scan_id, mode, matches: saved.append((scan_id, mode, matches)),
    )
    monkeypatch.setattr(scheduled_chart_scan, "BATCH_SIZE", 1)

    report = scheduled_chart_scan.run_full_chart_scan()

    assert [(mode, offset) for mode, offset, _, _ in batches] == [
        ("daily_top_100", 0),
        ("daily_top_100", 1),
        ("top_songs", 0),
        ("top_songs", 1),
    ]
    assert len({scan_id for _, _, _, scan_id in batches}) == 2
    assert len(saved) == 4
    assert report["daily_top_100"]["scanned_regions"] == 2
    assert report["top_songs"]["scanned_regions"] == 2


def test_full_scan_requires_database_url(monkeypatch):
    monkeypatch.setattr(scheduled_chart_scan.os, "environ", {})

    try:
        scheduled_chart_scan.run_full_chart_scan()
    except RuntimeError as error:
        assert str(error) == "DATABASE_URL must be configured for the scheduled chart scan."
    else:
        raise AssertionError("Expected a missing DATABASE_URL error")
