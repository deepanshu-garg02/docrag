/**
 * Reciprocal Rank Fusion (RRF): merge several ranked lists into one.
 *
 *   score(doc) = Σ over lists  weight / (k + rank_in_list)
 *
 * Why RRF instead of adding raw scores? Vector scores (cosine, ~0.2..0.9) and
 * BM25 scores (unbounded, negative in SQLite) are on completely different
 * scales. RRF only uses RANKS, so no normalization is needed. k=60 is the value
 * from the original paper (Cormack et al., 2009). It dampens the advantage of
 * being #1 vs #2, so agreement between lists matters more than one list's top pick.
 */
export interface FusedResult {
  id: string;
  score: number;
}

export function reciprocalRankFusion(lists: string[][], k = 60, weights?: number[]): FusedResult[] {
  const scores = new Map<string, number>();
  lists.forEach((list, li) => {
    const w = weights?.[li] ?? 1;
    list.forEach((id, idx) => {
      scores.set(id, (scores.get(id) ?? 0) + w / (k + idx + 1));
    });
  });
  return [...scores.entries()]
    .map(([id, score]) => ({ id, score }))
    .sort((a, b) => b.score - a.score);
}
