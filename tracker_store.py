"""Neon-backed persistence for each authenticated user's music tracker."""
import asyncio
import json
import os
import threading
import unicodedata
from concurrent.futures import TimeoutError as FutureTimeout
from datetime import date, datetime, timezone
from uuid import UUID
from zoneinfo import ZoneInfo

import asyncpg


_loop = None
_loop_thread = None
_loop_lock = threading.Lock()
_pool = None


def _start_loop():
    global _loop, _loop_thread
    with _loop_lock:
        if _loop is None:
            _loop = asyncio.new_event_loop()
            _loop_thread = threading.Thread(target=_loop.run_forever, name="tracker-db-loop", daemon=True)
            _loop_thread.start()
    return _loop


async def _get_pool():
    global _pool
    if _pool is None:
        database_url = os.environ.get("DATABASE_URL")
        if not database_url:
            raise RuntimeError("Neon database is not configured")
        _pool = await asyncpg.create_pool(dsn=database_url, min_size=1, max_size=8, command_timeout=45)
    return _pool


def _run(coro):
    loop = _start_loop()
    future = asyncio.run_coroutine_threadsafe(coro, loop)
    try:
        return future.result(timeout=60)
    except FutureTimeout:
        future.cancel()
        raise RuntimeError("Database request timed out")


def _decode_json(value):
    return json.loads(value) if isinstance(value, str) else value


def _normalize_chart_value(value):
    normalized = unicodedata.normalize("NFKD", str(value or ""))
    normalized = "".join(character for character in normalized if not unicodedata.combining(character))
    return " ".join("".join(character.casefold() if character.isalnum() else " " for character in normalized).split())


_KST = ZoneInfo("Asia/Seoul")


def _kst_today(now=None):
    current = now or datetime.now(timezone.utc)
    return current.astimezone(_KST).date()


def _chart_history_records(scan_id, chart_mode, matches, snapshot_date=None):
    scan_id = scan_id if isinstance(scan_id, UUID) else UUID(str(scan_id))
    snapshot_date = snapshot_date or _kst_today()
    records = []
    for match in matches:
        song = match.get("song") or {}
        song_name = str(song.get("name") or "").strip()
        if not song_name:
            continue
        try:
            rank = int(match.get("rank"))
        except (TypeError, ValueError):
            continue
        if not 1 <= rank <= 200:
            continue
        isrc = str(song.get("isrc") or "").strip().casefold()
        song_key = (
            f"name:{_normalize_chart_value(song_name)}|artist:{_normalize_chart_value(song.get('artist_name'))}"
        )
        country_code = str(match.get("country_code") or "").strip().casefold()
        region_name = str(match.get("region") or "").strip()
        location_key = f"city:{_normalize_chart_value(region_name)}" if country_code == "city" else country_code
        for item in match.get("matched_items") or []:
            try:
                item_id = UUID(str(item.get("id")))
            except (AttributeError, TypeError, ValueError):
                continue
            records.append((
                scan_id,
                item_id,
                chart_mode,
                snapshot_date,
                country_code,
                region_name or country_code.upper(),
                location_key,
                song_key,
                str(song.get("id") or ""),
                isrc or None,
                song_name,
                song.get("artist_name"),
                song.get("artwork_url"),
                song.get("link"),
                rank,
                rank,
            ))
    return records


async def _upsert_item_and_snapshot(user_id, item, payload):
    pool = await _get_pool()
    async with pool.acquire() as connection:
        async with connection.transaction():
            record = await connection.fetchrow(
                """
                INSERT INTO public.music_tracker_items
                    (user_id, kind, catalog_id, name, artist_name, artwork_url, storefront)
                VALUES ($1, $2, $3, $4, $5, $6, $7)
                ON CONFLICT (user_id, kind, catalog_id, storefront)
                DO UPDATE SET name = EXCLUDED.name,
                              artist_name = EXCLUDED.artist_name,
                              artwork_url = EXCLUDED.artwork_url,
                              updated_at = now()
                RETURNING id, user_id, kind, catalog_id, name, artist_name,
                          artwork_url, storefront, created_at, updated_at
                """,
                user_id,
                item["kind"],
                item["catalog_id"],
                item["name"],
                item.get("artist_name"),
                item.get("artwork_url"),
                item["storefront"],
            )
            previous_row = await connection.fetchrow(
                """
                SELECT payload::text AS payload_json
                FROM public.music_tracker_snapshots
                WHERE user_id = $1 AND entity_id = $2
                ORDER BY captured_at DESC, id DESC
                LIMIT 1
                """,
                user_id,
                record["id"],
            )
            previous = _decode_json(previous_row["payload_json"]) if previous_row else None
            changes = _diff_payload(item["kind"], previous, payload)
            await connection.execute(
                """
                INSERT INTO public.music_tracker_snapshots
                    (entity_id, user_id, payload, notable_changes)
                VALUES ($1, $2, $3::jsonb, $4::jsonb)
                """,
                record["id"],
                user_id,
                json.dumps(payload, ensure_ascii=False),
                json.dumps(changes, ensure_ascii=False),
            )
    return _item_record(record)


def _diff_payload(kind, previous, current):
    if previous is None:
        return {"baseline": True, "fields": [], "top_songs": None}

    fields = ("name", "artist_name", "album_name", "release_date", "isrc", "genres") if kind == "song" else (
        "name", "origin", "genres", "latest_release"
    )
    changed = [
        {"field": key, "before": previous.get(key), "after": current.get(key)}
        for key in fields
        if previous.get(key) != current.get(key)
    ]
    top_songs = None
    if kind == "artist":
        old_songs = previous.get("top_songs") or []
        new_songs = current.get("top_songs") or []
        old_ids = [song.get("id") for song in old_songs]
        new_ids = [song.get("id") for song in new_songs]
        if old_ids != new_ids:
            old_by_id = {song.get("id"): song for song in old_songs}
            new_by_id = {song.get("id"): song for song in new_songs}
            old_positions = {song_id: index + 1 for index, song_id in enumerate(old_ids)}
            new_positions = {song_id: index + 1 for index, song_id in enumerate(new_ids)}
            top_songs = {
                "added": [new_by_id[song_id].get("name") for song_id in new_ids if song_id not in old_by_id],
                "removed": [old_by_id[song_id].get("name") for song_id in old_ids if song_id not in new_by_id],
                "reordered": [
                    {"name": new_by_id[song_id].get("name"), "from": old_positions[song_id], "to": new_positions[song_id]}
                    for song_id in new_ids
                    if song_id in old_positions and old_positions[song_id] != new_positions[song_id]
                ][:10],
            }
    return {"baseline": False, "fields": changed, "top_songs": top_songs}


def _item_record(record):
    return {
        "id": str(record["id"]),
        "kind": record["kind"],
        "catalog_id": record["catalog_id"],
        "name": record["name"],
        "artist_name": record["artist_name"],
        "artwork_url": record["artwork_url"],
        "storefront": record["storefront"],
        "created_at": record["created_at"].isoformat(),
        "updated_at": record["updated_at"].isoformat(),
    }


async def _list_items(user_id):
    pool = await _get_pool()
    rows = await pool.fetch(
        """
        SELECT i.id::text AS id, i.kind, i.catalog_id, i.name, i.artist_name,
               i.artwork_url, i.storefront, i.created_at, i.updated_at,
               latest.captured_at, latest.payload::text AS payload_json
        FROM public.music_tracker_items AS i
        LEFT JOIN LATERAL (
            SELECT s.captured_at, s.payload
            FROM public.music_tracker_snapshots AS s
            WHERE s.user_id = i.user_id AND s.entity_id = i.id
            ORDER BY s.captured_at DESC, s.id DESC
            LIMIT 1
        ) AS latest ON true
        WHERE i.user_id = $1
        ORDER BY i.updated_at DESC, i.id
        LIMIT 50
        """,
        user_id,
    )
    return [
        {
            "id": row["id"],
            "kind": row["kind"],
            "catalog_id": row["catalog_id"],
            "name": row["name"],
            "artist_name": row["artist_name"],
            "artwork_url": row["artwork_url"],
            "storefront": row["storefront"],
            "created_at": row["created_at"].isoformat(),
            "updated_at": row["updated_at"].isoformat(),
            "latest_captured_at": row["captured_at"].isoformat() if row["captured_at"] else None,
            "latest": _decode_json(row["payload_json"]) if row["payload_json"] else None,
        }
        for row in rows
    ]


async def _get_item(user_id, item_id):
    pool = await _get_pool()
    row = await pool.fetchrow(
        """
        SELECT id::text AS id, kind, catalog_id, name, artist_name, artwork_url, storefront
        FROM public.music_tracker_items
        WHERE id = $1 AND user_id = $2
        """,
        item_id,
        user_id,
    )
    return dict(row) if row else None


async def _add_snapshot(user_id, item_id, item, payload):
    pool = await _get_pool()
    async with pool.acquire() as connection:
        async with connection.transaction():
            previous_row = await connection.fetchrow(
                """
                SELECT payload::text AS payload_json
                FROM public.music_tracker_snapshots
                WHERE user_id = $1 AND entity_id = $2
                ORDER BY captured_at DESC, id DESC
                LIMIT 1
                """,
                user_id,
                item_id,
            )
            previous = _decode_json(previous_row["payload_json"]) if previous_row else None
            changes = _diff_payload(item["kind"], previous, payload)
            await connection.execute(
                """
                UPDATE public.music_tracker_items
                SET name = $1, artist_name = $2, artwork_url = $3, updated_at = now()
                WHERE id = $4 AND user_id = $5
                """,
                item["name"],
                item.get("artist_name"),
                item.get("artwork_url"),
                item_id,
                user_id,
            )
            await connection.execute(
                """
                INSERT INTO public.music_tracker_snapshots
                    (entity_id, user_id, payload, notable_changes)
                VALUES ($1, $2, $3::jsonb, $4::jsonb)
                """,
                item_id,
                user_id,
                json.dumps(payload, ensure_ascii=False),
                json.dumps(changes, ensure_ascii=False),
            )
    return changes


async def _history(user_id, item_id, limit):
    pool = await _get_pool()
    rows = await pool.fetch(
        """
        SELECT id, captured_at, payload::text AS payload_json,
               notable_changes::text AS changes_json
        FROM public.music_tracker_snapshots
        WHERE user_id = $1 AND entity_id = $2
        ORDER BY captured_at DESC, id DESC
        LIMIT $3
        """,
        user_id,
        item_id,
        limit,
    )
    return [
        {
            "id": row["id"],
            "captured_at": row["captured_at"].isoformat(),
            "payload": _decode_json(row["payload_json"]),
            "notable_changes": _decode_json(row["changes_json"]),
        }
        for row in rows
    ]


async def _delete_item(user_id, item_id):
    pool = await _get_pool()
    async with pool.acquire() as connection:
        async with connection.transaction():
            item = await connection.fetchrow(
                "SELECT id FROM public.music_tracker_items WHERE id = $1 AND user_id = $2 FOR UPDATE",
                item_id,
                user_id,
            )
            if not item:
                return False
            await connection.execute(
                "DELETE FROM public.music_tracker_snapshots WHERE entity_id = $1 AND user_id = $2",
                item_id,
                user_id,
            )
            await connection.execute(
                "DELETE FROM public.music_tracker_items WHERE id = $1 AND user_id = $2",
                item_id,
                user_id,
            )
    return True


def add_item_and_snapshot(user_id, item, payload):
    return _run(_upsert_item_and_snapshot(user_id, item, payload))


def list_items(user_id):
    return _run(_list_items(user_id))


def get_item(user_id, item_id):
    return _run(_get_item(user_id, item_id))


def add_snapshot(user_id, item_id, item, payload):
    return _run(_add_snapshot(user_id, item_id, item, payload))


def history(user_id, item_id, limit):
    return _run(_history(user_id, item_id, limit))


def delete_item(user_id, item_id):
    return _run(_delete_item(user_id, item_id))


async def _list_shared_items():
    pool = await _get_pool()
    rows = await pool.fetch(
        """
        SELECT i.id::text AS id, i.kind, i.catalog_id, i.name, i.artist_name,
               i.artwork_url, i.storefront, i.created_at, i.updated_at,
               latest.captured_at, latest.payload::text AS payload_json
        FROM public.music_tracker_shared_items AS i
        LEFT JOIN LATERAL (
            SELECT s.captured_at, s.payload
            FROM public.music_tracker_shared_snapshots AS s
            WHERE s.entity_id = i.id
            ORDER BY s.captured_at DESC, s.id DESC
            LIMIT 1
        ) AS latest ON true
        ORDER BY i.updated_at DESC, i.id
        LIMIT 100
        """
    )
    return [
        {
            "id": row["id"],
            "kind": row["kind"],
            "catalog_id": row["catalog_id"],
            "name": row["name"],
            "artist_name": row["artist_name"],
            "artwork_url": row["artwork_url"],
            "storefront": row["storefront"],
            "created_at": row["created_at"].isoformat(),
            "updated_at": row["updated_at"].isoformat(),
            "latest_captured_at": row["captured_at"].isoformat() if row["captured_at"] else None,
            "latest": _decode_json(row["payload_json"]) if row["payload_json"] else None,
        }
        for row in rows
    ]


async def _shared_history(item_id, limit):
    pool = await _get_pool()
    rows = await pool.fetch(
        """
        SELECT id, captured_at, payload::text AS payload_json,
               notable_changes::text AS changes_json
        FROM public.music_tracker_shared_snapshots
        WHERE entity_id = $1
        ORDER BY captured_at DESC, id DESC
        LIMIT $2
        """,
        item_id,
        limit,
    )
    return [
        {
            "id": row["id"],
            "captured_at": row["captured_at"].isoformat(),
            "payload": _decode_json(row["payload_json"]),
            "notable_changes": _decode_json(row["changes_json"]),
        }
        for row in rows
    ]


def list_shared_items():
    return _run(_list_shared_items())


def shared_history(item_id, limit):
    return _run(_shared_history(item_id, limit))


async def _save_shared_chart_matches(scan_id, chart_mode, matches):
    records = _chart_history_records(scan_id, chart_mode, matches)
    if not records:
        return 0
    pool = await _get_pool()
    async with pool.acquire() as connection:
        await connection.executemany(
            """
            INSERT INTO public.music_tracker_chart_history
                (scan_id, tracked_item_id, chart_mode, snapshot_date, country_code,
                 region_name, location_key, song_key, song_id, isrc, song_name,
                 artist_name, artwork_url, link, rank, best_rank)
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)
            ON CONFLICT (chart_mode, scan_id, tracked_item_id, location_key, song_key)
            DO UPDATE SET scan_id = EXCLUDED.scan_id,
                          country_code = EXCLUDED.country_code,
                          region_name = EXCLUDED.region_name,
                          song_id = EXCLUDED.song_id,
                          isrc = EXCLUDED.isrc,
                          song_name = EXCLUDED.song_name,
                          artist_name = EXCLUDED.artist_name,
                          artwork_url = EXCLUDED.artwork_url,
                          link = EXCLUDED.link,
                          rank = LEAST(music_tracker_chart_history.rank, EXCLUDED.rank),
                          best_rank = LEAST(music_tracker_chart_history.best_rank, EXCLUDED.best_rank),
                          captured_at = now()
            """,
            records,
        )
    return len(records)


async def _shared_chart_history(chart_mode, scan_id):
    pool = await _get_pool()
    rows = await pool.fetch(
        """
        WITH ranked AS (
            SELECT h.*,
                   MIN(h.best_rank) OVER (PARTITION BY h.location_key, h.song_key) AS peak_rank,
                   ROW_NUMBER() OVER (
                       PARTITION BY h.location_key, h.song_key
                       ORDER BY h.captured_at DESC, h.id DESC
                   ) AS latest_row
            FROM public.music_tracker_chart_history AS h
            INNER JOIN public.music_tracker_shared_items AS tracked
                ON tracked.id = h.tracked_item_id
            WHERE h.chart_mode = $1
        )
        SELECT country_code, region_name, song_id, isrc, song_name, artist_name,
               artwork_url, link, rank, peak_rank, scan_id, captured_at
        FROM ranked
        WHERE latest_row = 1
        ORDER BY song_name, region_name
        """,
        chart_mode,
    )
    return [
        {
            "region": row["region_name"],
            "country_code": row["country_code"],
            "rank": row["rank"] if row["scan_id"] == scan_id else None,
            "peak_rank": row["peak_rank"],
            "current": row["scan_id"] == scan_id,
            "last_seen_at": row["captured_at"].isoformat(),
            "song": {
                "id": row["song_id"],
                "isrc": row["isrc"],
                "name": row["song_name"],
                "artist_name": row["artist_name"],
                "artwork_url": row["artwork_url"],
                "link": row["link"],
            },
        }
        for row in rows
    ]


def save_shared_chart_matches(scan_id, chart_mode, matches):
    return _run(_save_shared_chart_matches(scan_id, chart_mode, matches))


def shared_chart_history(chart_mode, scan_id):
    return _run(_shared_chart_history(chart_mode, scan_id))


async def _shared_chart_scans(chart_mode, limit, snapshot_date=None, offset=0):
    pool = await _get_pool()
    rows = await pool.fetch(
        """
        SELECT scan_id, chart_mode,
               (MAX(captured_at) AT TIME ZONE 'Asia/Seoul')::date AS snapshot_date,
               MAX(captured_at) AS scanned_at,
               COUNT(DISTINCT (location_key, song_key)) AS placement_count,
               COUNT(DISTINCT location_key) AS region_count
        FROM public.music_tracker_chart_history
        WHERE ($1::text IS NULL OR chart_mode = $1)
        GROUP BY scan_id, chart_mode
        HAVING ($2::date IS NULL OR (MAX(captured_at) AT TIME ZONE 'Asia/Seoul')::date = $2::date)
        ORDER BY MAX(captured_at) DESC, scan_id DESC
        LIMIT $3 OFFSET $4
        """,
        chart_mode,
        snapshot_date,
        limit,
        offset,
    )
    return [
        {
            "scan_id": str(row["scan_id"]),
            "chart_mode": row["chart_mode"],
            "snapshot_date": row["snapshot_date"].isoformat(),
            "scanned_at": row["scanned_at"].isoformat(),
            "placement_count": int(row["placement_count"]),
            "region_count": int(row["region_count"]),
        }
        for row in rows
    ]


def shared_chart_scans(chart_mode=None, limit=50, snapshot_date=None, offset=0):
    return _run(_shared_chart_scans(chart_mode, limit, snapshot_date, offset))


async def _shared_chart_scan(scan_id):
    scan_id = scan_id if isinstance(scan_id, UUID) else UUID(str(scan_id))
    pool = await _get_pool()
    async with pool.acquire() as connection:
        scan = await connection.fetchrow(
            """
            SELECT scan_id, chart_mode,
                   (MAX(captured_at) AT TIME ZONE 'Asia/Seoul')::date AS snapshot_date,
                   MAX(captured_at) AS scanned_at,
                   COUNT(DISTINCT (location_key, song_key)) AS placement_count,
                   COUNT(DISTINCT location_key) AS region_count
            FROM public.music_tracker_chart_history
            WHERE scan_id = $1
            GROUP BY scan_id, chart_mode
            ORDER BY MAX(captured_at) DESC
            LIMIT 1
            """,
            scan_id,
        )
        if scan is None:
            return None

        rows = await connection.fetch(
            """
            WITH scan_matches AS (
                SELECT DISTINCT ON (location_key, song_key)
                       chart_mode, location_key, song_key, country_code, region_name,
                       song_id, isrc, song_name, artist_name, artwork_url, link,
                       rank, captured_at
                FROM public.music_tracker_chart_history
                WHERE scan_id = $1 AND chart_mode = $2
                ORDER BY location_key, song_key, rank ASC, captured_at DESC, id DESC
            ), peak_ranks AS (
                SELECT h.location_key, h.song_key, MIN(h.best_rank) AS peak_rank
                FROM public.music_tracker_chart_history AS h
                INNER JOIN scan_matches AS s
                    ON s.location_key = h.location_key AND s.song_key = h.song_key
                WHERE h.chart_mode = $2
                GROUP BY h.location_key, h.song_key
            )
            SELECT s.country_code, s.region_name, s.song_id, s.isrc, s.song_name,
                   s.artist_name, s.artwork_url, s.link, s.rank,
                   COALESCE(p.peak_rank, s.rank) AS peak_rank, s.captured_at
            FROM scan_matches AS s
            LEFT JOIN peak_ranks AS p
                ON p.location_key = s.location_key AND p.song_key = s.song_key
            ORDER BY s.region_name, s.rank, s.song_name
            """,
            scan_id,
            scan["chart_mode"],
        )

    return {
        "scan": {
            "scan_id": str(scan["scan_id"]),
            "chart_mode": scan["chart_mode"],
            "snapshot_date": scan["snapshot_date"].isoformat(),
            "scanned_at": scan["scanned_at"].isoformat(),
            "placement_count": int(scan["placement_count"]),
            "region_count": int(scan["region_count"]),
        },
        "matches": [
            {
                "region": row["region_name"],
                "country_code": row["country_code"],
                "rank": row["rank"],
                "peak_rank": row["peak_rank"],
                "last_seen_at": row["captured_at"].isoformat(),
                "song": {
                    "id": row["song_id"],
                    "isrc": row["isrc"],
                    "name": row["song_name"],
                    "artist_name": row["artist_name"],
                    "artwork_url": row["artwork_url"],
                    "link": row["link"],
                },
            }
            for row in rows
        ],
    }


def shared_chart_scan(scan_id):
    return _run(_shared_chart_scan(scan_id))
