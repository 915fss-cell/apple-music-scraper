"""Token-protected cron trigger for full shared chart-history scans."""
import copy
import hmac
import logging
import os
import threading
from datetime import datetime, timezone
from uuid import uuid4

from bottle import request, response, route

import tracker_routes
import tracker_store


logger = logging.getLogger(__name__)
_BATCH_SIZE = 10
_state_lock = threading.Lock()
_scan_state = {
    "status": "idle",
    "started_at": None,
    "finished_at": None,
    "charts": {},
    "error": None,
}


def _authorized(authorization=None):
    configured_secret = os.environ.get("CRON_SECRET", "")
    if len(configured_secret) < 32:
        return False, 503
    if authorization is None:
        authorization = request.get_header("Authorization", "")
    scheme, separator, supplied_secret = authorization.partition(" ")
    if not separator or scheme.lower() != "bearer" or not supplied_secret:
        return False, 401
    try:
        matches = hmac.compare_digest(
            supplied_secret.encode("utf-8"), configured_secret.encode("utf-8")
        )
    except UnicodeError:
        matches = False
    return matches, 200 if matches else 401


def _run_full_scan():
    with _state_lock:
        _scan_state.update({"status": "running", "charts": {}, "error": None})

    try:
        tracked_items = tracker_store.list_shared_items()
        for chart_mode in tracker_routes.CHART_MODES:
            scan_id = uuid4()
            regions = tracker_routes._chart_scan_regions(chart_mode)
            chart_state = {
                "scan_id": str(scan_id),
                "total_regions": len(regions),
                "scanned_regions": 0,
                "failed_regions": [],
            }
            with _state_lock:
                _scan_state["charts"][chart_mode] = chart_state

            for offset in range(0, len(regions), _BATCH_SIZE):
                result, error = tracker_routes._scan_shared_batch(
                    tracked_items, offset, _BATCH_SIZE, chart_mode, scan_id
                )
                if error:
                    raise RuntimeError("A chart batch could not be prepared.")
                tracker_store.save_shared_chart_matches(
                    scan_id, chart_mode, result["matches"]
                )
                with _state_lock:
                    chart_state["scanned_regions"] += result["scanned_regions"]
                    chart_state["failed_regions"].extend(result["failed_regions"])

        with _state_lock:
            _scan_state["status"] = "completed"
    except Exception:
        logger.exception("Scheduled full chart scan failed")
        with _state_lock:
            _scan_state["status"] = "failed"
            _scan_state["error"] = "The scheduled scan failed; see server logs for details."
    finally:
        from datetime import datetime, timezone

        with _state_lock:
            _scan_state["finished_at"] = datetime.now(timezone.utc).isoformat()


@route("/tracker/cron/scan", method="POST")
def trigger_full_chart_scan():
    authorized, status = _authorized()
    if not authorized:
        from bottle import response

        response.status = status
        return {"error": "Cron authentication is not configured." if status == 503 else "Unauthorized."}

    with _state_lock:
        if _scan_state["status"] == "running":
            from bottle import response

            response.status = 409
            return {"error": "A full chart scan is already running."}
        from datetime import datetime, timezone

        _scan_state.update({
            "status": "queued",
            "started_at": datetime.now(timezone.utc).isoformat(),
            "finished_at": None,
            "charts": {},
            "error": None,
        })
        worker = threading.Thread(target=_run_full_scan, name="scheduled-chart-scan", daemon=True)
        worker.start()

    from bottle import response

    response.status = 202
    return {"status": "queued", "status_url": "/tracker/cron/scan/status"}


@route("/tracker/cron/scan/status", method="GET")
def full_chart_scan_status():
    authorized, status = _authorized()
    if not authorized:
        from bottle import response

        response.status = status
        return {"error": "Cron authentication is not configured." if status == 503 else "Unauthorized."}
    with _state_lock:
        return copy.deepcopy(_scan_state)
