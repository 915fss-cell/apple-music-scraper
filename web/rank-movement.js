export function chartSongKey(song = {}) {
  const normalize = (value) => String(value || "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLocaleLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
  return `${normalize(song.name)}\u0000${normalize(song.artist_name)}`;
}

function placementKey(match) {
  const countryCode = String(match.country_code || "").trim().toLocaleLowerCase();
  const region = String(match.region || "").trim().toLocaleLowerCase();
  return `${countryCode}\u0000${region}\u0000${chartSongKey(match.song)}`;
}

export async function fetchPreviousRanks(chartMode, scanId, scannedAt, lookbackHours = null) {
  const params = new URLSearchParams({ chart_mode: chartMode, limit: "2000" });
  const scansResponse = await fetch(`/tracker/public/live-filter/scans?${params}`, {
    headers: { Accept: "application/json" },
  });
  if (!scansResponse.ok) return null;

  const scansBody = await scansResponse.json().catch(() => ({}));
  const scans = Array.isArray(scansBody.scans) ? scansBody.scans : [];
  const selectedIndex = scans.findIndex((scan) => scan.scan_id === scanId);
  const selectedScan = selectedIndex >= 0 ? scans[selectedIndex] : null;
  const earlierScans = (selectedScan ? scans.slice(selectedIndex + 1) : scans)
    .filter((scan) => scan.chart_mode === chartMode && new Date(scan.scanned_at) < new Date(scannedAt));
  const targetTime = lookbackHours === null
    ? null
    : new Date(new Date(scannedAt).getTime() - lookbackHours * 60 * 60 * 1000);
  const previousScan = targetTime
    ? earlierScans
      .filter((scan) => new Date(scan.scanned_at) <= targetTime)
      .sort((left, right) => new Date(right.scanned_at) - new Date(left.scanned_at))[0]
    : earlierScans[0];
  if (!previousScan) return null;

  const previousResponse = await fetch(`/tracker/public/live-filter/scans/${encodeURIComponent(previousScan.scan_id)}`, {
    headers: { Accept: "application/json" },
  });
  if (!previousResponse.ok) return null;
  const previousBody = await previousResponse.json().catch(() => ({}));
  const ranks = new Map();
  for (const match of Array.isArray(previousBody.matches) ? previousBody.matches : []) {
    ranks.set(placementKey(match), match.rank);
  }
  return ranks;
}

export function annotateRankMovement(matches, previousRanks, baselineLabel = "previous scan") {
  return matches.map((match) => {
    if (!previousRanks) return { ...match, previous_rank: null, movement: null };
    const previousRank = previousRanks.get(placementKey(match)) ?? null;
    const currentRank = match.rank ?? null;
    if (currentRank === null) {
      return { ...match, previous_rank: previousRank, movement: previousRank === null ? null : { label: "OUT", kind: "out", description: `Ranked #${previousRank} ${baselineLabel}; now out of the chart` } };
    }
    if (previousRank === null) {
      return { ...match, previous_rank: null, movement: { label: "NEW", kind: "new", description: `New to the chart since ${baselineLabel}` } };
    }
    const change = previousRank - currentRank;
    if (change === 0) return { ...match, previous_rank: previousRank, movement: { label: "—", kind: "same", description: `Rank unchanged since ${baselineLabel}` } };
    return {
      ...match,
      previous_rank: previousRank,
      movement: change > 0
        ? { label: `↑ ${change}`, kind: "up", description: `Up ${change} ${change === 1 ? "position" : "positions"} from #${previousRank} ${baselineLabel}` }
        : { label: `↓ ${Math.abs(change)}`, kind: "down", description: `Down ${Math.abs(change)} ${Math.abs(change) === 1 ? "position" : "positions"} from #${previousRank} ${baselineLabel}` },
    };
  });
}
