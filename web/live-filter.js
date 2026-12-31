import { annotateRankMovement, fetchPreviousRanks } from "/rank-movement.js";

let chartMatches = [];
let activeView = "song";
let activeChartLabel = "Daily Top 100";
const CHART_LABELS = {
  daily_top_100: "Daily Top 100",
  city_top_25: "City Top 25",
  top_songs: "Top Songs",
  top_albums: "Top Albums",
  top_playlists: "Top Playlists",
  top_music_videos: "Top Music Videos",
};
const BATCH_SIZE = 10;
const $ = (selector) => document.querySelector(selector);

function renderChartButtons() {
  const select = $("#chartSelect");
  const group = $("#chartFilterButtons");
  group.replaceChildren(...Array.from(select.options, ({ value, textContent }) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "chart-filter-button";
    button.textContent = textContent;
    button.setAttribute("aria-pressed", String(select.value === value));
    button.disabled = select.disabled;
    button.addEventListener("click", () => {
      select.value = value;
      select.dispatchEvent(new Event("change"));
    });
    return button;
  }));
}

function setStatus(message, kind = "") {
  const status = $("#scanStatus");
  status.dataset.kind = kind;
  status.replaceChildren(document.createTextNode(message));
}

function showLoading(message) {
  const status = $("#scanStatus");
  status.dataset.kind = "";
  status.replaceChildren();
  const spinner = document.createElement("span");
  spinner.className = "spinner";
  spinner.setAttribute("aria-hidden", "true");
  status.append(spinner, document.createTextNode(message));
}

function safeImageUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === "https:" ? url.toString() : "";
  } catch {
    return "";
  }
}

function makeArtwork(song, sizeClass = "artwork") {
  const image = document.createElement("img");
  image.className = sizeClass;
  image.alt = "";
  image.loading = "lazy";
  const artworkUrl = safeImageUrl(song?.artwork_url);
  if (artworkUrl) image.src = artworkUrl;
  return image;
}

function makeSongLink(song, className) {
  const title = document.createElement(song?.link && /^https:\/\//.test(song.link) ? "a" : "span");
  title.className = className;
  title.textContent = song?.name || "Unknown song";
  if (title.tagName === "A") {
    title.href = song.link;
    title.target = "_blank";
    title.rel = "noreferrer";
  }
  return title;
}

function makeMovementCell(movement) {
  const cell = document.createElement("span");
  cell.className = `movement${movement ? ` movement-${movement.kind}` : ""}`;
  cell.textContent = movement?.label || "—";
  if (movement) cell.setAttribute("aria-label", movement.description);
  return cell;
}

function makeRow(song, rank, showArtwork = false, peakRank = null, movement = null) {
  const row = document.createElement("div");
  row.className = "group-row";
  const rankCell = document.createElement("span");
  rankCell.className = "rank";
  rankCell.textContent = rank ? `#${rank}` : "—";
  const songCell = document.createElement("div");
  songCell.className = "row-song";
  if (showArtwork) songCell.append(makeArtwork(song));
  const copy = document.createElement("div");
  copy.className = "row-copy";
  copy.append(makeSongLink(song, "row-title"));
  const artist = document.createElement("span");
  artist.className = "row-artist";
  artist.textContent = song?.artist_name || "Unknown artist";
  copy.append(artist);
  songCell.append(copy);
  const peakCell = document.createElement("span");
  peakCell.className = "peak-rank";
  peakCell.textContent = peakRank ? `#${peakRank}` : "—";
  row.append(rankCell, makeMovementCell(movement), songCell, peakCell);
  return row;
}

function groupBySong(matches) {
  const songs = new Map();
  for (const match of matches) {
    const song = match.song || {};
    const key = song.isrc || `${song.name || ""}\u0000${song.artist_name || ""}`.toLocaleLowerCase();
    if (!songs.has(key)) songs.set(key, { song, regions: [] });
    songs.get(key).regions.push(match);
  }
  return [...songs.values()].sort((left, right) =>
    (left.song.name || "").localeCompare(right.song.name || "", undefined, { sensitivity: "base" }));
}

function groupByRegion(matches) {
  const regions = new Map();
  for (const match of matches) {
    const key = `${match.country_code || ""}\u0000${match.region || ""}`;
    if (!regions.has(key)) regions.set(key, { name: match.region || "Unknown region", code: match.country_code, songs: [] });
    regions.get(key).songs.push(match);
  }
  return [...regions.values()].sort((left, right) => left.name.localeCompare(right.name, undefined, { sensitivity: "base" }));
}

function makeGroupCard(titleText, subtitleText, countText, rows, song = null, currentCount = null) {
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
  if (subtitleText) {
    const subtitle = document.createElement("span");
    subtitle.className = "group-subtitle";
    subtitle.textContent = subtitleText;
    copy.append(subtitle);
  }
  if (currentCount !== null) {
    const current = document.createElement("span");
    current.className = "group-current";
    current.textContent = `${currentCount} current`;
    copy.append(current);
  }
  identity.append(copy);
  const count = document.createElement("span");
  count.className = "count-badge";
  count.textContent = countText;
  header.append(identity, count);
  const labels = document.createElement("div");
  labels.className = "group-labels";
  labels.setAttribute("aria-hidden", "true");
  labels.append(document.createTextNode("Rank"));
  const movementLabel = document.createElement("span");
  movementLabel.textContent = "Move";
  labels.append(movementLabel);
  const middleLabel = document.createElement("span");
  middleLabel.textContent = activeView === "song" ? "Region" : "Song";
  labels.append(middleLabel);
  const peakLabel = document.createElement("span");
  peakLabel.className = "peak-rank";
  peakLabel.textContent = "Peak";
  labels.append(peakLabel);
  card.append(header, labels, ...rows);
  return card;
}

function renderSongView(list) {
  for (const group of groupBySong(chartMatches)) {
    const regions = group.regions.sort((a, b) => (a.rank || 999) - (b.rank || 999) || (a.peak_rank || 999) - (b.peak_rank || 999));
    const rows = regions.map((match) => {
      const row = document.createElement("div");
      row.className = "group-row";
      const rank = document.createElement("span");
      rank.className = "rank";
      rank.textContent = match.rank ? `#${match.rank}` : "—";
      const region = document.createElement("span");
      region.className = "region";
      region.textContent = match.country_code === "global" ? "Global" : `${match.country_code || ""} · ${match.region || "Unknown region"}`;
      const peak = document.createElement("span");
      peak.className = "peak-rank";
      peak.textContent = match.peak_rank ? `#${match.peak_rank}` : "—";
      row.append(rank, makeMovementCell(match.movement), region, peak);
      return row;
    });
    const currentCount = regions.filter((match) => match.current).length;
    list.append(makeGroupCard(
      group.song.name || "Unknown song",
      group.song.artist_name || "Unknown artist",
      `${regions.length} ${regions.length === 1 ? "region" : "regions"}`,
      rows,
      group.song,
      currentCount,
    ));
  }
}

function renderRegionView(list) {
  for (const group of groupByRegion(chartMatches)) {
    const songs = group.songs.sort((a, b) => (a.rank || a.peak_rank || 999) - (b.rank || b.peak_rank || 999));
    const rows = songs.map((match) => makeRow(match.song, match.rank, true, match.peak_rank, match.movement));
    list.append(makeGroupCard(group.name, group.code === "global" ? "GLOBAL CHART" : activeChartLabel.toUpperCase(), `${songs.length} ${songs.length === 1 ? "match" : "matches"}`, rows));
  }
}

function renderMatches() {
  const list = $("#matchList");
  list.replaceChildren();
  if (!chartMatches.length) {
    const empty = document.createElement("p");
    empty.className = "status";
    empty.textContent = "No shared tracked songs or artists appeared in the scanned regional charts.";
    list.append(empty);
    return;
  }
  if (activeView === "song") renderSongView(list);
  else renderRegionView(list);
}

async function fetchScanBatch(offset, chartMode, scanId = null) {
  const params = new URLSearchParams({ offset: String(offset), limit: String(BATCH_SIZE), chart_mode: chartMode });
  if (scanId) params.set("scan_id", scanId);
  const response = await fetch(`/tracker/public/live-filter?${params}`, {
    headers: { Accept: "application/json" },
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(body.error || `Chart batch failed with HTTP ${response.status}.`);
  }
  return body;
}

async function fetchChartHistory(chartMode, scanId) {
  const params = new URLSearchParams({ chart_mode: chartMode, scan_id: scanId });
  const response = await fetch(`/tracker/public/live-filter/history?${params}`, {
    headers: { Accept: "application/json" },
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(body.error || `Chart history failed with HTTP ${response.status}.`);
  }
  return body;
}

async function fetchSavedScan(scanId) {
  const response = await fetch(`/tracker/public/live-filter/scans/${encodeURIComponent(scanId)}`, {
    headers: { Accept: "application/json" },
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(body.error || `Saved chart results failed with HTTP ${response.status}.`);
  }
  return body;
}

async function loadLatestSavedScan(chartMode = null) {
  const params = new URLSearchParams({ limit: "1" });
  if (chartMode) params.set("chart_mode", chartMode);
  const response = await fetch(`/tracker/public/live-filter/scans?${params}`, {
    headers: { Accept: "application/json" },
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(body.error || `Saved chart history failed with HTTP ${response.status}.`);
  }
  return Array.isArray(body.scans) ? body.scans[0] || null : null;
}

async function showSavedScan(scanSummary) {
  if (!scanSummary) {
    chartMatches = [];
    $("#results").hidden = true;
    setStatus(`No saved results for ${CHART_LABELS[$("#chartSelect").value]}. Start a scan to create history.`);
    return;
  }

  showLoading("Loading the latest saved chart results…");
  const saved = await fetchSavedScan(scanSummary.scan_id);
  const scan = saved.scan;
  const chartMode = scan.chart_mode;
  const chartLabel = CHART_LABELS[chartMode] || scan.chart_name || "Apple Music chart";
  const locationLabel = chartMode === "city_top_25" ? "cities" : "regions";
  $("#chartSelect").value = chartMode;
  $("#scanButton").textContent = chartMode === "city_top_25" ? "Scan cities" : "Scan regions";
  activeChartLabel = chartLabel;
  renderChartButtons();

  chartMatches = (Array.isArray(saved.matches) ? saved.matches : []).map((match) => ({
    ...match,
    current: true,
    peak_rank: match.peak_rank || match.rank,
  }));
  const previousRanks = await fetchPreviousRanks(chartMode, scan.scan_id, scan.scanned_at).catch(() => null);
  chartMatches = annotateRankMovement(chartMatches, previousRanks);
  chartMatches.sort((left, right) => left.region.localeCompare(right.region) || (left.rank || left.peak_rank || 999) - (right.rank || right.peak_rank || 999));
  $("#summaryTitle").textContent = `${chartMatches.length} ${chartLabel} ${chartMatches.length === 1 ? "placement" : "placements"}`;
  $("#summaryDetail").textContent = `${scan.region_count} ${locationLabel} · movement vs previous saved scan · past placements retained`;
  $("#scanTime").textContent = `Saved ${new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Seoul" }).format(new Date(scan.scanned_at))} KST`;
  $("#results").hidden = false;
  renderMatches();
  setStatus("Showing the latest saved results. Scan again only when you want to refresh them.");
}

async function runScan() {
  const button = $("#scanButton");
  const chartSelect = $("#chartSelect");
  const chartMode = chartSelect.value;
  const chartLabel = CHART_LABELS[chartMode];
  activeChartLabel = chartLabel;
  button.disabled = true;
  chartSelect.disabled = true;
  renderChartButtons();
  $("#results").hidden = true;
  chartMatches = [];
  showLoading(`Starting a ${chartLabel} scan…`);
  try {
    let offset = 0;
    let totalRegions = 0;
    let scannedRegions = 0;
    let unavailableRegions = 0;
    let scannedAt = new Date().toISOString();
    let scanId = null;
    const liveMatches = [];
    do {
      const body = await fetchScanBatch(offset, chartMode, scanId);
      scanId = scanId || body.scan_id;
      if (!scanId) throw new Error("The scan did not return a history identifier. Please try again.");
      totalRegions = body.total_regions || 0;
      scannedRegions += body.scanned_regions || 0;
      unavailableRegions += (body.failed_regions || []).length;
      liveMatches.push(...(body.matches || []));
      offset = body.next_offset || 0;
      scannedAt = body.scanned_at || scannedAt;
      showLoading(`Scanned ${scannedRegions} of ${totalRegions} regions…`);
      if (!body.has_more) break;
    } while (true);

    let historyWarning = "";
    try {
      const history = await fetchChartHistory(chartMode, scanId);
      const savedMatches = Array.isArray(history.matches) ? history.matches : [];
      if (savedMatches.length || !liveMatches.length) {
        chartMatches = savedMatches;
      } else {
        chartMatches = liveMatches.map((match) => ({ ...match, current: true, peak_rank: match.rank }));
        historyWarning = "The live scan finished, but saved chart history could not be loaded.";
      }
    } catch {
      chartMatches = liveMatches.map((match) => ({ ...match, current: true, peak_rank: match.rank }));
      historyWarning = "The live scan finished, but saved chart history could not be loaded.";
    }
    const previousRanks = await fetchPreviousRanks(chartMode, scanId, scannedAt).catch(() => null);
    chartMatches = annotateRankMovement(chartMatches, previousRanks);
    chartMatches.sort((left, right) => left.region.localeCompare(right.region) || (left.rank || left.peak_rank || 999) - (right.rank || right.peak_rank || 999));
    $("#summaryTitle").textContent = `${chartMatches.length} ${chartLabel} ${chartMatches.length === 1 ? "placement" : "placements"}`;
    const locationLabel = chartMode === "city_top_25" ? "cities" : "regions";
    $("#summaryDetail").textContent = `${scannedRegions} of ${totalRegions} ${locationLabel} scanned · movement vs previous scan · past placements retained${unavailableRegions ? ` · ${unavailableRegions} unavailable` : ""}`;
    $("#scanTime").textContent = `Scanned ${new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Seoul" }).format(new Date(scannedAt))} KST`;
    $("#results").hidden = false;
    renderMatches();
    setStatus(historyWarning || "Regional chart scan complete.", historyWarning ? "error" : "");
  } catch (error) {
    setStatus(error.message || "The regional chart scan failed. Please try again.", "error");
  } finally {
    button.disabled = false;
    chartSelect.disabled = false;
    renderChartButtons();
  }
}

$("#chartSelect").addEventListener("change", async (event) => {
  const chartMode = event.target.value;
  $("#scanButton").textContent = chartMode === "city_top_25" ? "Scan cities" : "Scan regions";
  renderChartButtons();
  $("#results").hidden = true;
  chartMatches = [];
  showLoading("Loading saved results for this chart…");
  try {
    const scan = await loadLatestSavedScan(chartMode);
    if ($("#chartSelect").value === chartMode) await showSavedScan(scan);
  } catch (error) {
    setStatus(error.message || "Saved chart results could not be loaded.", "error");
  }
});
renderChartButtons();
$("#scanButton").addEventListener("click", runScan);
loadLatestSavedScan()
  .then((scan) => showSavedScan(scan))
  .catch((error) => setStatus(error.message || "Saved chart results could not be loaded.", "error"));
document.querySelectorAll(".filter-button").forEach((button) => {
  button.addEventListener("click", () => {
    activeView = button.dataset.view;
    document.querySelectorAll(".filter-button").forEach((filterButton) => {
      filterButton.setAttribute("aria-pressed", String(filterButton === button));
    });
    renderMatches();
  });
});
