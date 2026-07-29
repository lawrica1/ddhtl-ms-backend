/**
 * Character Error Rate (CER) utilities.
 *
 * CER = (Levenshtein edit distance between the AI's raw output and the
 * human-verified final value) / (length of the human-verified value).
 *
 * The verifier's saved value is treated as ground truth — this is what lets
 * the system self-report a real, reproducible CER from live usage instead of
 * a one-off manual benchmark.
 */

function levenshteinDistance(a, b) {
  const s = a ?? '';
  const t = b ?? '';
  const m = s.length;
  const n = t.length;
  if (m === 0) return n;
  if (n === 0) return m;

  const dp = new Array(n + 1);
  for (let j = 0; j <= n; j++) dp[j] = j;

  for (let i = 1; i <= m; i++) {
    let prevDiagonal = dp[0];
    dp[0] = i;
    for (let j = 1; j <= n; j++) {
      const temp = dp[j];
      dp[j] = s[i - 1] === t[j - 1]
        ? prevDiagonal
        : 1 + Math.min(prevDiagonal, dp[j], dp[j - 1]);
      prevDiagonal = temp;
    }
  }
  return dp[n];
}

/**
 * Per-field CER. `reference` is the verifier-confirmed final value (ground
 * truth); `hypothesis` is what the AI originally extracted.
 * Returns null when there is no reference text to measure against.
 */
function characterErrorRate(hypothesis, reference) {
  const ref = String(reference ?? '').trim();
  const hyp = String(hypothesis ?? '').trim();
  if (ref.length === 0) return hyp.length === 0 ? null : 1;
  const distance = levenshteinDistance(hyp, ref);
  return Math.min(1, distance / ref.length);
}

/**
 * Corpus-level CER across multiple {hypothesis, reference} pairs, weighted
 * by reference length (the standard CER aggregation — avoids letting short
 * fields dominate the average the way a plain mean of per-field CERs would).
 */
function aggregateCER(pairs) {
  let totalDistance = 0;
  let totalLength = 0;
  for (const { hypothesis, reference } of pairs) {
    const ref = String(reference ?? '').trim();
    if (ref.length === 0) continue;
    totalDistance += levenshteinDistance(String(hypothesis ?? '').trim(), ref);
    totalLength += ref.length;
  }
  if (totalLength === 0) return null;
  return Math.min(1, totalDistance / totalLength);
}

module.exports = { levenshteinDistance, characterErrorRate, aggregateCER };
