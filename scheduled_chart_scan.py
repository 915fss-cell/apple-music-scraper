"""Scan all shared Apple Music chart modes and persist daily chart history."""
import json
import logging
import os
from uuid import uuid4

import tracker_routes
import tracker_store


logger = logging.getLogger(__name__)
BATCH_SIZE = 10


def run_full_chart_scan():
    if not os.environ.get("DATABASE_URL"):
        raise RuntimeError("DATABASE_URL must be configured for the scheduled chart scan.")

    tracked_items = tracker_store.list_shared_items()
    report = {}
    for chart_mode in tracker_routes.CHART_MODES:
        scan_id = uuid4()
        regions = tracker_routes._chart_scan_regions(chart_mode)
        chart_report = {
            "scan_id": str(scan_id),
            "total_regions": len(regions),
            "scanned_regions": 0,
            "failed_regions": [],
        }
        for offset in range(0, len(regions), BATCH_SIZE):
            result, error = tracker_routes._scan_shared_batch(
                tracked_items, offset, BATCH_SIZE, chart_mode, scan_id
            )
            if error:
                raise RuntimeError(f"Could not prepare {chart_mode} batch at offset {offset}.")
            tracker_store.save_shared_chart_matches(
                scan_id, chart_mode, result["matches"]
            )
            chart_report["scanned_regions"] += result["scanned_regions"]
            chart_report["failed_regions"].extend(result["failed_regions"])
        report[chart_mode] = chart_report
        logger.info("Finished %s scan: %s", chart_mode, json.dumps(chart_report))

    return report


def main():
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    report = run_full_chart_scan()
    print(json.dumps(report, ensure_ascii=False, indent=2))
    failed_count = sum(len(chart["failed_regions"]) for chart in report.values())
    if failed_count:
        raise SystemExit(f"Chart scan completed with {failed_count} unavailable regions.")


if __name__ == "__main__":
    main()
