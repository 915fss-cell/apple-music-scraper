import tracker_cron


def test_cron_scan_runs_every_chart_mode_and_all_batches(monkeypatch):
    chart_modes = {"daily_top_100": ("Daily Top 100", "daily"), "top_songs": ("Top Songs", "songs")}
    regions_by_mode = {
        "daily_top_100": [("Global", "global", {}), ("US", "us", {})],
        "top_songs": [("US", "us", {}), ("KR", "kr", {})],
    }
    batches = []
    saved = []
    monkeypatch.setattr(tracker_cron.tracker_routes, "CHART_MODES", chart_modes)
    monkeypatch.setattr(tracker_cron.tracker_store, "list_shared_items", lambda: [{"id": "item"}])
    monkeypatch.setattr(
        tracker_cron.tracker_routes,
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

    monkeypatch.setattr(tracker_cron.tracker_routes, "_scan_shared_batch", scan_batch)
    monkeypatch.setattr(
        tracker_cron.tracker_store,
        "save_shared_chart_matches",
        lambda scan_id, mode, matches: saved.append((scan_id, mode, matches)),
    )
    monkeypatch.setattr(tracker_cron, "_BATCH_SIZE", 1)

    tracker_cron._run_full_scan()

    assert [(mode, offset) for mode, offset, _, _ in batches] == [
        ("daily_top_100", 0),
        ("daily_top_100", 1),
        ("top_songs", 0),
        ("top_songs", 1),
    ]
    assert len({scan_id for _, _, _, scan_id in batches}) == 2
    assert len(saved) == 4
    assert tracker_cron._scan_state["status"] == "completed"
    assert tracker_cron._scan_state["charts"]["daily_top_100"]["scanned_regions"] == 2
    assert tracker_cron._scan_state["charts"]["top_songs"]["scanned_regions"] == 2


def test_cron_auth_requires_a_configured_long_secret(monkeypatch):
    monkeypatch.setattr(tracker_cron.os, "environ", {"CRON_SECRET": "too-short"})

    assert tracker_cron._authorized() == (False, 503)


def test_cron_auth_compares_bearer_token(monkeypatch):
    monkeypatch.setattr(tracker_cron.os, "environ", {"CRON_SECRET": "a" * 40})
    assert tracker_cron._authorized(f"Bearer {'a' * 40}") == (True, 200)
    assert tracker_cron._authorized(f"Bearer {'b' * 40}") == (False, 401)
