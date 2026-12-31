function songKey(song = {}) {
  const isrc = String(song.isrc || "").trim();
  return isrc
    ? isrc.toLocaleLowerCase()
    : `${song.name || ""}\u0000${song.artist_name || ""}`.trim().toLocaleLowerCase();
}

function placementKey(match) {
  const countryCode = String(match.country_code || "").trim().toLocaleLowerCase();
  const region = String(match.region || "").trim().toLocaleLowerCase();
  return `${countryCode}\u0000${region}\u0000${songKey(match.song)}`;
}

export async function fetchPreviousRanks(chartMode, scanId, scannedAt) {
  const params = new URLSearchParams({ chart_mode: chartMode, limit: "2000" });
  const scansResponse = await fetch(`/tracker/public/live-filter/scans?${params}`, {
    headers: { Accept: "application/json" },
  });
  if (!scansResponse.ok) return null;

  const scansBody = await scansResponse.json().catch(() => ({}));
  const scans = Array.isArray(scansBody.scans) ? scansBody.scans : [];
  const selectedIndex = scans.findIndex((scan) => scan.scan_id === scanId);
  const selectedScan = selectedIndex >= 0 ? scans[selectedIndex] : null;
  const previousScan = selectedScan
    ? scans.slice(selectedIndex + 1).find((scan) => scan.chart_mode === chartMode)
    : scans.find((scan) => scan.chart_mode === chartMode && new Date(scan.scanned_at) < new Date(scannedAt));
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

export function annotateRankMovement(matches, previousRanks) {
  return matches.map((match) => {
    if (!previousRanks) return { ...match, previous_rank: null, movement: null };
    const previousRank = previousRanks.get(placementKey(match)) ?? null;
    const currentRank = match.rank ?? null;
    if (currentRank === null) {
      return { ...match, previous_rank: previousRank, movement: previousRank === null ? null : { label: "OUT", kind: "out", description: `Previously ranked #${previousRank}; now out of the chart` } };
    }
    if (previousRank === null) {
      return { ...match, previous_rank: null, movement: { label: "NEW", kind: "new", description: "New to the chart since the previous scan" } };
    }
    const change = previousRank - currentRank;
    if (change === 0) return { ...match, previous_rank: previousRank, movement: { label: "—", kind: "same", description: "Rank unchanged since the previous scan" } };
    return {
      ...match,
      previous_rank: previousRank,
      movement: change > 0
        ? { label: `↑ ${change}`, kind: "up", description: `Up ${change} ${change === 1 ? "position" : "positions"} from #${previousRank}` }
        : { label: `↓ ${Math.abs(change)}`, kind: "down", description: `Down ${Math.abs(change)} ${Math.abs(change) === 1 ? "position" : "positions"} from #${previousRank}` },
    };
  });
}
