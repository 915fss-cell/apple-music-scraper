const $ = (selector) => document.querySelector(selector);
const state = { scans: [], selectedId: null, matches: [], scan: null };

function setStatus(element, message, kind = "") {
  element.dataset.kind = kind;
  element.textContent = message;
  element.hidden = false;
}

function formatDate(value) {
  const [year, month, day] = String(value || "").split("-").map(Number);
  if (!year || !month || !day) return "Unknown date";
  return new Intl.DateTimeFormat(undefined, { dateStyle: "medium" }).format(new Date(year, month - 1, day));
}

function formatTimestamp(value) {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? "Unknown capture time"
    : new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(date);
}

function plural(value, singular, multiple = `${singular}s`) {
  return `${value} ${value === 1 ? singular : multiple}`;
}

async function requestJson(url) {
  const response = await fetch(url, { headers: { Accept: "application/json" } });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.error || `Request failed with HTTP ${response.status}.`);
  return body;
}

function makeScanButton(scan) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "scan-button";
  button.dataset.scanId = scan.scan_id;
  button.setAttribute("aria-pressed", String(scan.scan_id === state.selectedId));
  button.setAttribute("aria-label", `${scan.chart_name}, ${formatDate(scan.snapshot_date)}, ${plural(scan.placement_count, "placement")}`);

  const top = document.createElement("span");
  top.className = "scan-topline";
  const name = document.createElement("span");
  name.className = "scan-name";
  name.textContent = scan.chart_name;
  const date = document.createElement("time");
  date.className = "scan-date";
  date.dateTime = scan.snapshot_date;
  date.textContent = formatDate(scan.snapshot_date);
  top.append(name, date);

  const meta = document.createElement("span");
  meta.className = "scan-meta";
  const placements = document.createElement("span");
  placements.textContent = plural(scan.placement_count, "placement");
  const regions = document.createElement("span");
  regions.textContent = plural(scan.region_count, "region");
  meta.append(placements, regions);
  button.append(top, meta);
  button.addEventListener("click", () => loadScan(scan.scan_id));
  return button;
}

function renderScanList() {
  const list = $("#scanList");
  list.replaceChildren();
  $("#scanTotal").textContent = plural(state.scans.length, "scan");
  if (!state.scans.length) {
    setStatus($("#scanStatus"), "No saved chart results yet. Run a scan from Live Filter to start building history.");
    return;
  }
  $("#scanStatus").hidden = true;
  for (const scan of state.scans) {
    const item = document.createElement("li");
    item.append(makeScanButton(scan));
    list.append(item);
  }
}

function safeMusicUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === "https:" ? url.toString() : "";
  } catch {
    return "";
  }
}

function makeSongCell(song) {
  const cell = document.createElement("td");
  cell.className = "song-cell";
  const url = safeMusicUrl(song?.link);
  const title = document.createElement(url ? "a" : "span");
  title.className = "song-title";
  title.textContent = song?.name || "Unknown song";
  if (url) {
    title.href = url;
    title.target = "_blank";
    title.rel = "noreferrer";
  }
  const artist = document.createElement("span");
  artist.className = "song-artist";
  artist.textContent = song?.artist_name || "Unknown artist";
  cell.append(title, artist);
  return cell;
}

function renderResults() {
  const body = $("#resultsBody");
  const query = $("#resultSearch").value.trim().toLocaleLowerCase();
  const visible = state.matches.filter((match) => {
    const song = match.song || {};
    return [match.region, match.country_code, song.name, song.artist_name]
      .some((value) => String(value || "").toLocaleLowerCase().includes(query));
  });
  body.replaceChildren();
  for (const match of visible) {
    const row = document.createElement("tr");
    const region = document.createElement("td");
    region.className = "region-cell";
    region.textContent = match.country_code === "global"
      ? "Global"
      : `${match.region || "Unknown region"}${match.country_code ? ` · ${match.country_code.toUpperCase()}` : ""}`;
    const rank = document.createElement("td");
    rank.className = "rank-cell";
    rank.textContent = match.rank ? `#${match.rank}` : "—";
    const peak = document.createElement("td");
    peak.className = "peak-cell";
    peak.textContent = match.peak_rank ? `#${match.peak_rank}` : "—";
    row.append(region, makeSongCell(match.song), rank, peak);
    body.append(row);
  }
  $("#resultCount").textContent = query
    ? `Showing ${visible.length} of ${state.matches.length} saved ${state.matches.length === 1 ? "placement" : "placements"}`
    : `${plural(state.matches.length, "saved placement")} across ${plural(state.scan?.region_count || 0, "region")}`;
  $("#resultsEmpty").hidden = visible.length > 0;
}

function showDetail(scan, matches) {
  state.scan = scan;
  state.matches = matches;
  $("#detailTitle").textContent = scan.chart_name;
  $("#detailMeta").textContent = `${formatTimestamp(scan.scanned_at)} · ${plural(scan.region_count, "region")} scanned`;
  $("#detailStatus").hidden = true;
  $("#detailContent").hidden = false;
  $("#resultSearch").value = "";
  renderResults();
}

async function loadScan(scanId) {
  state.selectedId = scanId;
  renderScanList();
  $("#detailContent").hidden = true;
  setStatus($("#detailStatus"), "Loading saved placements…");
  try {
    const body = await requestJson(`/tracker/public/live-filter/scans/${encodeURIComponent(scanId)}`);
    showDetail(body.scan, Array.isArray(body.matches) ? body.matches : []);
  } catch (error) {
    setStatus($("#detailStatus"), error.message || "Saved chart results could not be loaded.", "error");
  }
}

async function loadScans() {
  const params = new URLSearchParams({ limit: "100" });
  const chartMode = $("#chartFilter").value;
  if (chartMode) params.set("chart_mode", chartMode);
  state.selectedId = null;
  state.scan = null;
  state.matches = [];
  $("#detailContent").hidden = true;
  $("#detailTitle").textContent = "Select a saved scan";
  $("#detailMeta").textContent = "Saved placements will appear here.";
  setStatus($("#scanStatus"), "Loading saved scans…");
  setStatus($("#detailStatus"), "Choose a scan to view its saved chart results.");
  try {
    const body = await requestJson(`/tracker/public/live-filter/scans?${params}`);
    state.scans = Array.isArray(body.scans) ? body.scans : [];
    renderScanList();
    if (state.scans.length) await loadScan(state.scans[0].scan_id);
  } catch (error) {
    state.scans = [];
    renderScanList();
    setStatus($("#scanStatus"), error.message || "Saved chart history could not be loaded.", "error");
  }
}

$("#chartFilter").addEventListener("change", loadScans);
$("#refreshButton").addEventListener("click", loadScans);
$("#resultSearch").addEventListener("input", renderResults);
loadScans();
