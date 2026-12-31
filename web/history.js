const $ = (selector) => document.querySelector(selector);
const state = { scans: [], selectedId: null, matches: [], scan: null, selectedDate: null, calendarMonth: new Date(new Date().getFullYear(), new Date().getMonth(), 1) };
const weekdays = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

function dateKey(year, month, day) {
  return `${year}-${String(month + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

function renderCalendar() {
  const grid = $("#calendarGrid");
  const year = state.calendarMonth.getFullYear();
  const month = state.calendarMonth.getMonth();
  const monthScans = new Map();
  for (const scan of state.scans) {
    if (!monthScans.has(scan.snapshot_date)) monthScans.set(scan.snapshot_date, []);
    monthScans.get(scan.snapshot_date).push(scan);
  }
  $("#calendarTitle").textContent = new Intl.DateTimeFormat(undefined, { month: "long", year: "numeric" }).format(state.calendarMonth);
  grid.replaceChildren();
  for (const weekday of weekdays) {
    const label = document.createElement("span");
    label.className = "calendar-weekday";
    label.textContent = weekday;
    grid.append(label);
  }
  const firstWeekday = new Date(year, month, 1).getDay();
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  for (let index = 0; index < 42; index += 1) {
    const day = index - firstWeekday + 1;
    if (day < 1 || day > daysInMonth) {
      const blank = document.createElement("span");
      blank.setAttribute("aria-hidden", "true");
      grid.append(blank);
      continue;
    }
    const key = dateKey(year, month, day);
    const savedScans = monthScans.get(key) || [];
    const button = document.createElement("button");
    button.type = "button";
    button.className = `calendar-day${savedScans.length ? " has-results" : ""}`;
    button.textContent = String(day);
    button.disabled = savedScans.length === 0;
    button.setAttribute("aria-label", `${formatDate(key)}${savedScans.length ? `, ${plural(savedScans.length, "saved scan")}` : ", no saved results"}`);
    button.setAttribute("aria-pressed", String(state.selectedDate === key));
    if (savedScans.length) button.addEventListener("click", () => selectCalendarDate(key));
    grid.append(button);
  }
  $("#calendarClear").hidden = !state.selectedDate;
}

function selectCalendarDate(date) {
  state.selectedDate = state.selectedDate === date ? null : date;
  renderCalendar();
  renderScanList();
  if (state.selectedDate) {
    const scan = state.scans.find((entry) => entry.snapshot_date === state.selectedDate);
    if (scan) loadScan(scan.scan_id);
  }
}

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
  const visibleScans = state.selectedDate
    ? state.scans.filter((scan) => scan.snapshot_date === state.selectedDate)
    : state.scans;
  list.replaceChildren();
  $("#scanTotal").textContent = plural(visibleScans.length, "scan");
  if (!state.scans.length) {
    setStatus($("#scanStatus"), "No saved chart results yet. Run a scan from Live Filter to start building history.");
    return;
  }
  if (!visibleScans.length) {
    setStatus($("#scanStatus"), `No saved scans for ${formatDate(state.selectedDate)}.`);
    return;
  }
  $("#scanStatus").hidden = true;
  for (const scan of visibleScans) {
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
  state.selectedDate = null;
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
    if (state.scans.length) {
      const [year, month] = state.scans[0].snapshot_date.split("-").map(Number);
      if (year && month) state.calendarMonth = new Date(year, month - 1, 1);
    }
    renderCalendar();
    renderScanList();
    if (state.scans.length) await loadScan(state.scans[0].scan_id);
  } catch (error) {
    state.scans = [];
    renderCalendar();
    renderScanList();
    setStatus($("#scanStatus"), error.message || "Saved chart history could not be loaded.", "error");
  }
}

$("#chartFilter").addEventListener("change", loadScans);
$("#refreshButton").addEventListener("click", loadScans);
$("#resultSearch").addEventListener("input", renderResults);
$("#previousMonth").addEventListener("click", () => {
  state.calendarMonth = new Date(state.calendarMonth.getFullYear(), state.calendarMonth.getMonth() - 1, 1);
  renderCalendar();
});
$("#nextMonth").addEventListener("click", () => {
  state.calendarMonth = new Date(state.calendarMonth.getFullYear(), state.calendarMonth.getMonth() + 1, 1);
  renderCalendar();
});
$("#calendarClear").addEventListener("click", () => {
  state.selectedDate = null;
  renderCalendar();
  renderScanList();
});
renderCalendar();
loadScans();
