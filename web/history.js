import { annotateRankMovement, chartSongKey, fetchPreviousRanks } from "/rank-movement.js";

const $ = (selector) => document.querySelector(selector);
const state = { scans: [], selectedId: null, selectedHour: null, matches: [], scan: null, selectedDate: null, browseChartMode: "", activeView: "song", calendarMonth: new Date(new Date().getFullYear(), new Date().getMonth(), 1) };
const weekdays = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const chartChoices = Array.from($("#chartFilter").options, ({ value, textContent }) => ({ value, label: textContent }));
const KST_HOUR_FORMATTER = new Intl.DateTimeFormat("en-GB", {
  hour: "2-digit",
  hourCycle: "h23",
  timeZone: "Asia/Seoul",
});

function renderChartFilterButtons() {
  const select = $("#chartFilter");
  const group = $("#chartFilterButtons");
  const options = Array.from(select.options, ({ value, textContent }) => ({ value, label: textContent }))
    .filter(({ label }) => label !== "All chart types" && label !== "Choose a chart");
  group.replaceChildren(...options.map(({ value, label }) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "chart-filter-button";
    button.textContent = label;
    button.setAttribute("aria-pressed", String(select.value === value));
    button.addEventListener("click", () => {
      select.value = value;
      select.dispatchEvent(new Event("change"));
      renderChartFilterButtons();
    });
    return button;
  }));
}

function restoreChartChoices(selectedMode = "") {
  const select = $("#chartFilter");
  select.replaceChildren(...chartChoices.map(({ value, label }) => {
    const option = document.createElement("option");
    option.value = value;
    option.textContent = label;
    return option;
  }));
  select.value = selectedMode;
  renderChartFilterButtons();
}

function showDateChartChoices(dateScans) {
  const select = $("#chartFilter");
  const choices = new Map(dateScans.map((scan) => [scan.chart_mode, scan.chart_name]));
  const placeholder = document.createElement("option");
  placeholder.value = "";
  placeholder.textContent = "Choose a chart";
  select.replaceChildren(placeholder);
  for (const [value, label] of choices) {
    const option = document.createElement("option");
    option.value = value;
    option.textContent = label;
    select.append(option);
  }
  renderChartFilterButtons();
}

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

async function fetchAllScans(filters = {}) {
  const pageSize = 2000;
  const scans = [];
  for (let offset = 0; ; offset += pageSize) {
    const params = new URLSearchParams({ ...filters, limit: String(pageSize), offset: String(offset) });
    const body = await requestJson(`/tracker/public/live-filter/scans?${params}`);
    const page = Array.isArray(body.scans) ? body.scans : [];
    scans.push(...page);
    if (page.length < pageSize) return scans;
  }
}

async function selectCalendarDate(date) {
  state.selectedDate = date;
  state.selectedHour = null;
  state.browseChartMode = $("#chartFilter").value;
  state.selectedId = null;
  $(".scan-controls .control-label").textContent = "Chart for selected day";
  $("#scanList").hidden = true;
  $("#hourTimelinePanel").hidden = true;
  $("#detailContent").hidden = true;
  $("#detailTitle").textContent = "Choose a chart";
  $("#detailMeta").textContent = `${formatDate(date)} · Select a chart to view its results.`;
  setStatus($("#scanStatus"), `Loading scans for ${formatDate(date)}…`);
  setStatus($("#detailStatus"), "Choose a chart for this day to view its songs and regions.");
  renderCalendar();
  try {
    const scansForDate = await fetchAllScans({ snapshot_date: date });
    const scansById = new Map(state.scans.map((scan) => [scan.scan_id, scan]));
    for (const scan of scansForDate) scansById.set(scan.scan_id, scan);
    state.scans = [...scansById.values()].sort((left, right) =>
      new Date(right.scanned_at).getTime() - new Date(left.scanned_at).getTime());
    showDateChartChoices(scansForDate);
    renderCalendar();
    renderScanList();
  } catch (error) {
    showDateChartChoices([]);
    renderScanList();
    setStatus($("#scanStatus"), error.message || "Saved chart history could not be loaded.", "error");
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
    : `${new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Seoul" }).format(date)} KST`;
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

function hourLabel(hour) {
  return new Intl.DateTimeFormat(undefined, {
    hour: "numeric",
    hour12: true,
    timeZone: "Asia/Seoul",
  }).format(new Date(Date.UTC(2026, 0, 1, hour - 9)));
}

function formatHourScan(scan) {
  return new Intl.DateTimeFormat(undefined, {
    hour: "numeric",
    minute: "2-digit",
    timeZone: "Asia/Seoul",
  }).format(new Date(scan.scanned_at));
}

function renderHourTimeline(scans) {
  const scansByHour = new Map(Array.from({ length: 24 }, (_, hour) => [hour, []]));
  for (const scan of scans) {
    const hour = Number(KST_HOUR_FORMATTER.format(new Date(scan.scanned_at)));
    scansByHour.get(hour).push(scan);
  }
  const timeline = $("#hourTimeline");
  timeline.replaceChildren();
  for (let hour = 0; hour < 24; hour += 1) {
    const hourScans = scansByHour.get(hour).sort((left, right) =>
      new Date(right.scanned_at).getTime() - new Date(left.scanned_at).getTime());
    const button = document.createElement("button");
    button.type = "button";
    button.className = `hour-button${hourScans.length ? " has-scans" : ""}`;
    button.disabled = hourScans.length === 0;
    button.setAttribute("aria-pressed", String(state.selectedHour === hour));
    button.setAttribute("aria-label", `${hourLabel(hour)} KST, ${plural(hourScans.length, "saved scan")}`);
    button.title = hourScans.length ? `${plural(hourScans.length, "saved scan")} at ${hourLabel(hour)} KST` : `${hourLabel(hour)} KST, no saved scans`;
    button.append(document.createTextNode(hourLabel(hour)));
    if (hourScans.length) {
      const count = document.createElement("span");
      count.textContent = String(hourScans.length);
      button.append(count);
      button.addEventListener("click", () => selectHour(hour, hourScans));
    }
    timeline.append(button);
  }
  if (state.selectedHour !== null && scansByHour.get(state.selectedHour).length) {
    renderHourScans(scansByHour.get(state.selectedHour));
  } else {
    $("#hourScanList").hidden = true;
    $("#hourTimelineHint").textContent = `${plural(scans.length, "saved scan")} across 24 hours · Times shown in Korea Standard Time (KST).`;
  }
}

function renderHourScans(scans) {
  const sortedScans = [...scans].sort((left, right) =>
    new Date(right.scanned_at).getTime() - new Date(left.scanned_at).getTime());
  const list = $("#hourScanList");
  list.replaceChildren();
  list.hidden = false;
  $("#hourTimelineHint").textContent = `${hourLabel(state.selectedHour)} KST · ${plural(sortedScans.length, "saved scan")}`;
  for (const scan of sortedScans) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "hour-scan-button";
    button.textContent = formatHourScan(scan);
    button.setAttribute("aria-pressed", String(scan.scan_id === state.selectedId));
    button.setAttribute("aria-label", `Show saved scan from ${formatHourScan(scan)} KST`);
    button.addEventListener("click", () => loadScan(scan.scan_id));
    list.append(button);
  }
}

function selectHour(hour, scans) {
  state.selectedHour = hour;
  renderHourTimeline(state.scans.filter((scan) =>
    scan.snapshot_date === state.selectedDate && scan.chart_mode === $("#chartFilter").value));
  const latestScan = [...scans].sort((left, right) =>
    new Date(right.scanned_at).getTime() - new Date(left.scanned_at).getTime())[0];
  loadScan(latestScan.scan_id);
}

function renderScanList() {
  const list = $("#scanList");
  const chartMode = $("#chartFilter").value;
  if (state.selectedDate) {
    list.hidden = true;
    const visibleScans = state.scans.filter((scan) =>
      scan.snapshot_date === state.selectedDate && scan.chart_mode === chartMode
    );
    $("#scanTotal").textContent = plural(visibleScans.length, "scan");
    $("#hourTimelinePanel").hidden = !chartMode;
    if (!chartMode) {
      $("#hourScanList").hidden = true;
      setStatus($("#scanStatus"), `Choose a chart saved on ${formatDate(state.selectedDate)}.`);
      return;
    }
    if (!visibleScans.length) {
      $("#hourTimeline").replaceChildren();
      $("#hourScanList").hidden = true;
      $("#hourTimelineHint").textContent = `No saved scans for ${formatDate(state.selectedDate)}.`;
      setStatus($("#scanStatus"), `No saved scans for ${formatDate(state.selectedDate)}.`);
      return;
    }
    $("#scanStatus").hidden = true;
    renderHourTimeline(visibleScans);
    return;
  }

  list.hidden = false;
  $("#hourTimelinePanel").hidden = true;
  let visibleScans = chartMode
    ? state.scans.filter((scan) => scan.chart_mode === chartMode)
    : state.scans;
  list.replaceChildren();
  $("#scanTotal").textContent = plural(visibleScans.length, "scan");
  if (!state.scans.length) {
    setStatus($("#scanStatus"), "No saved chart results yet. Run a scan from Live Filter to start building history.");
    return;
  }
  if (!visibleScans.length) {
    setStatus($("#scanStatus"), "No saved scans are available for this chart.");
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

function makeSongLink(song, className) {
  const url = safeMusicUrl(song?.link);
  const title = document.createElement(url ? "a" : "span");
  title.className = className;
  title.textContent = song?.name || "Unknown song";
  if (url) {
    title.href = url;
    title.target = "_blank";
    title.rel = "noreferrer";
  }
  return title;
}

function makeArtwork(song, sizeClass = "artwork") {
  const image = document.createElement("img");
  image.className = sizeClass;
  image.alt = "";
  image.loading = "lazy";
  const url = safeMusicUrl(song?.artwork_url);
  if (url) image.src = url;
  return image;
}

function groupBySong(matches) {
  const groups = new Map();
  for (const match of matches) {
    const song = match.song || {};
    const key = chartSongKey(song);
    if (!groups.has(key)) groups.set(key, { song, regions: [] });
    groups.get(key).regions.push(match);
  }
  return [...groups.values()].sort((left, right) =>
    (left.song.name || "").localeCompare(right.song.name || "", undefined, { sensitivity: "base" }));
}

function groupByRegion(matches) {
  const groups = new Map();
  for (const match of matches) {
    const key = `${match.country_code || ""}\u0000${match.region || ""}`;
    if (!groups.has(key)) groups.set(key, { name: match.region || "Unknown region", code: match.country_code, songs: [] });
    groups.get(key).songs.push(match);
  }
  return [...groups.values()].sort((left, right) =>
    left.name.localeCompare(right.name, undefined, { sensitivity: "base" }));
}

function makeGroupCard(titleText, subtitleText, countText, rows, song = null) {
  const card = document.createElement("article");
  card.className = "group-card";
  const header = document.createElement("header");
  header.className = "group-head";
  const identity = document.createElement("div");
  identity.className = "group-identity";
  if (song) identity.append(makeArtwork(song));
  const copy = document.createElement("div");
  copy.className = "group-copy";
  const title = song ? makeSongLink(song, "group-title") : document.createElement("strong");
  if (!song) {
    title.className = "group-title";
    title.textContent = titleText;
  }
  copy.append(title);
  const subtitle = document.createElement("span");
  subtitle.className = "group-subtitle";
  subtitle.textContent = subtitleText;
  copy.append(subtitle);
  identity.append(copy);
  const count = document.createElement("span");
  count.className = "count-badge";
  count.textContent = countText;
  header.append(identity, count);
  const labels = document.createElement("div");
  labels.className = "group-labels";
  labels.setAttribute("aria-hidden", "true");
  labels.append(document.createTextNode("Rank"));
  const movement = document.createElement("span");
  movement.textContent = "Move";
  labels.append(movement);
  const middle = document.createElement("span");
  middle.textContent = state.activeView === "song" ? "Region" : "Song";
  labels.append(middle);
  const peak = document.createElement("span");
  peak.className = "peak-rank";
  peak.textContent = "Peak";
  labels.append(peak);
  card.append(header, labels, ...rows);
  return card;
}

function makeMovementCell(movement) {
  const cell = document.createElement("span");
  cell.className = `movement${movement ? ` movement-${movement.kind}` : ""}`;
  cell.textContent = movement?.label || "—";
  if (movement) cell.setAttribute("aria-label", movement.description);
  return cell;
}

function renderSongView(list, matches) {
  for (const group of groupBySong(matches)) {
    const regions = group.regions.sort((left, right) =>
      (left.rank || 999) - (right.rank || 999) || (left.peak_rank || 999) - (right.peak_rank || 999));
    const rows = regions.map((match) => {
      const row = document.createElement("div");
      row.className = "group-row";
      const rank = document.createElement("span");
      rank.className = "rank";
      rank.textContent = match.rank ? `#${match.rank}` : "—";
      const region = document.createElement("span");
      region.className = "region";
      region.textContent = match.country_code === "global"
        ? "Global"
        : `${match.country_code || ""} · ${match.region || "Unknown region"}`;
      const peak = document.createElement("span");
      peak.className = "peak-rank";
      peak.textContent = match.peak_rank ? `#${match.peak_rank}` : "—";
      row.append(rank, makeMovementCell(match.movement), region, peak);
      return row;
    });
    list.append(makeGroupCard(
      group.song.name || "Unknown song",
      group.song.artist_name || "Unknown artist",
      plural(regions.length, "region"),
      rows,
      group.song,
    ));
  }
}

function renderRegionView(list, matches) {
  for (const group of groupByRegion(matches)) {
    const songs = group.songs.sort((left, right) =>
      (left.rank || left.peak_rank || 999) - (right.rank || right.peak_rank || 999));
    const rows = songs.map((match) => {
      const row = document.createElement("div");
      row.className = "group-row";
      const rank = document.createElement("span");
      rank.className = "rank";
      rank.textContent = match.rank ? `#${match.rank}` : "—";
      const songCell = document.createElement("div");
      songCell.className = "row-song";
      songCell.append(makeArtwork(match.song || {}, "artwork row-artwork"));
      const copy = document.createElement("div");
      copy.className = "row-copy";
      copy.append(makeSongLink(match.song || {}, "row-title"));
      const artist = document.createElement("span");
      artist.className = "row-artist";
      artist.textContent = match.song?.artist_name || "Unknown artist";
      copy.append(artist);
      songCell.append(copy);
      const peak = document.createElement("span");
      peak.className = "peak-rank";
      peak.textContent = match.peak_rank ? `#${match.peak_rank}` : "—";
      row.append(rank, makeMovementCell(match.movement), songCell, peak);
      return row;
    });
    list.append(makeGroupCard(
      group.name,
      group.code === "global" ? "GLOBAL CHART" : (group.code || "").toUpperCase(),
      plural(songs.length, "match"),
      rows,
    ));
  }
}

function renderResults() {
  const list = $("#matchList");
  const query = $("#resultSearch").value.trim().toLocaleLowerCase();
  const visible = state.matches.filter((match) => {
    const song = match.song || {};
    return [match.region, match.country_code, song.name, song.artist_name]
      .some((value) => String(value || "").toLocaleLowerCase().includes(query));
  });
  list.replaceChildren();
  if (state.activeView === "song") renderSongView(list, visible);
  else renderRegionView(list, visible);
  if (!visible.length) {
    const empty = document.createElement("p");
    empty.className = "empty-matches";
    empty.textContent = "No saved placements match this search.";
    list.append(empty);
  }
  const groupCount = state.activeView === "song" ? groupBySong(visible).length : groupByRegion(visible).length;
  $("#resultCount").textContent = query
    ? `Showing ${plural(groupCount, state.activeView === "song" ? "song" : "region")} across ${plural(visible.length, "chart placement")}`
    : `${plural(groupCount, state.activeView === "song" ? "song" : "region")} · ${plural(state.matches.length, "chart placement")}`;
}

function showDetail(scan, matches, baselineLabel = "previous scan") {
  state.scan = scan;
  state.matches = matches;
  $("#detailTitle").textContent = scan.chart_name;
  $("#detailMeta").textContent = `${formatTimestamp(scan.scanned_at)} · ${plural(scan.region_count, "region")} scanned · rank movement vs ${baselineLabel}`;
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
    const matches = Array.isArray(body.matches) ? body.matches : [];
    const compareTo24HoursAgo = ["daily_top_100", "city_top_25"].includes(body.scan.chart_mode);
    const baselineLabel = compareTo24HoursAgo ? "24 hours ago" : "previous scan";
    const previousRanks = await fetchPreviousRanks(
      body.scan.chart_mode,
      scanId,
      body.scan.scanned_at,
      compareTo24HoursAgo ? 24 : null,
    ).catch(() => null);
    showDetail(body.scan, annotateRankMovement(matches, previousRanks, baselineLabel), baselineLabel);
  } catch (error) {
    setStatus($("#detailStatus"), error.message || "Saved chart results could not be loaded.", "error");
  }
}

async function loadScans() {
  state.selectedDate = null;
  state.selectedHour = null;
  state.selectedId = null;
  state.scan = null;
  state.matches = [];
  $("#detailContent").hidden = true;
  $("#detailTitle").textContent = "Select a saved scan";
  $("#detailMeta").textContent = "Saved placements will appear here.";
  setStatus($("#scanStatus"), "Loading saved scans…");
  setStatus($("#detailStatus"), "Choose a scan to view its saved chart results.");
  try {
    state.scans = await fetchAllScans();
    if (state.scans.length) {
      const [year, month] = state.scans[0].snapshot_date.split("-").map(Number);
      if (year && month) state.calendarMonth = new Date(year, month - 1, 1);
    }
    renderCalendar();
    renderScanList();
    const chartMode = $("#chartFilter").value;
    const firstScan = state.scans.find((scan) => !chartMode || scan.chart_mode === chartMode);
    if (firstScan) await loadScan(firstScan.scan_id);
  } catch (error) {
    state.scans = [];
    renderCalendar();
    renderScanList();
    setStatus($("#scanStatus"), error.message || "Saved chart history could not be loaded.", "error");
  }
}

$("#chartFilter").addEventListener("change", () => {
  state.selectedId = null;
  state.selectedHour = null;
  $("#detailContent").hidden = true;
  if (!state.selectedDate) {
    renderScanList();
    const selectedScan = state.scans.find((scan) =>
      !$("#chartFilter").value || scan.chart_mode === $("#chartFilter").value);
    if (selectedScan) loadScan(selectedScan.scan_id);
    else setStatus($("#detailStatus"), "No saved scans are available for this chart.");
    return;
  }
  renderScanList();
  setStatus($("#detailStatus"), "Choose an hour to view its saved chart results.");
});
$("#refreshButton").addEventListener("click", () => {
  if (state.selectedDate) {
    const selectedMode = $("#chartFilter").value || state.browseChartMode;
    restoreChartChoices(selectedMode);
    $(".scan-controls .control-label").textContent = "Chart type";
  }
  loadScans();
});
$("#resultSearch").addEventListener("input", renderResults);
document.querySelectorAll(".filter-button").forEach((button) => {
  button.addEventListener("click", () => {
    state.activeView = button.dataset.view;
    document.querySelectorAll(".filter-button").forEach((filter) => {
      filter.setAttribute("aria-pressed", String(filter === button));
    });
    renderResults();
  });
});
$("#previousMonth").addEventListener("click", () => {
  state.calendarMonth = new Date(state.calendarMonth.getFullYear(), state.calendarMonth.getMonth() - 1, 1);
  renderCalendar();
});
$("#nextMonth").addEventListener("click", () => {
  state.calendarMonth = new Date(state.calendarMonth.getFullYear(), state.calendarMonth.getMonth() + 1, 1);
  renderCalendar();
});
$("#calendarClear").addEventListener("click", () => {
  const selectedMode = state.browseChartMode;
  state.selectedDate = null;
  restoreChartChoices(selectedMode);
  $(".scan-controls .control-label").textContent = "Chart type";
  renderCalendar();
  loadScans();
});
renderChartFilterButtons();
renderCalendar();
loadScans();
