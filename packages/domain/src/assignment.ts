/**
 * Minimum-cost maximum matching on a bipartite graph (successive shortest augmenting paths).
 * Pairs as many left nodes as possible, and among those pairings picks the one with the lowest
 * total cost. Deterministic: edges are tried in the order given when costs tie. Graphs here are
 * small (one amount, a few days), so the simple O(V·E) Bellman-Ford search per augmentation is
 * enough.
 */
export interface AssignmentEdge<L extends string, R extends string> {
  left: L;
  right: R;
  cost: number;
}

export function minCostMaxMatching<L extends string, R extends string>(
  edges: readonly AssignmentEdge<L, R>[],
): Map<L, R> {
  const lefts = [...new Set(edges.map((edge) => edge.left))];
  const matchOfLeft = new Map<L, R>();
  const matchOfRight = new Map<R, L>();
  const costOf = new Map<string, number>();
  for (const edge of edges) {
    const key = `${edge.left}\u0000${edge.right}`;
    const known = costOf.get(key);
    if (known === undefined || edge.cost < known) costOf.set(key, edge.cost);
  }
  const edgeCost = (left: L, right: R) => costOf.get(`${left}\u0000${right}`) ?? 0;

  for (;;) {
    // Shortest path from any free left node to any free right node in the residual graph:
    // left → right along unused edges (+cost), right → left along matched edges (−cost).
    const distLeft = new Map<L, number>();
    const distRight = new Map<R, number>();
    const parentOfRight = new Map<R, L>();
    for (const left of lefts) if (!matchOfLeft.has(left)) distLeft.set(left, 0);
    for (let round = 0; round <= lefts.length + 1; round += 1) {
      let changed = false;
      for (const edge of edges) {
        const from = distLeft.get(edge.left);
        if (from === undefined || matchOfLeft.get(edge.left) === edge.right) continue;
        const candidate = from + edge.cost;
        const current = distRight.get(edge.right);
        if (current === undefined || candidate < current) {
          distRight.set(edge.right, candidate);
          parentOfRight.set(edge.right, edge.left);
          changed = true;
        }
      }
      for (const [right, left] of matchOfRight) {
        const from = distRight.get(right);
        if (from === undefined) continue;
        const candidate = from - edgeCost(left, right);
        const current = distLeft.get(left);
        if (current === undefined || candidate < current) {
          distLeft.set(left, candidate);
          changed = true;
        }
      }
      if (!changed) break;
    }
    let target: R | undefined;
    let best = Number.POSITIVE_INFINITY;
    for (const [right, distance] of distRight) {
      if (matchOfRight.has(right)) continue;
      if (distance < best) {
        best = distance;
        target = right;
      }
    }
    if (target === undefined) return matchOfLeft;
    // Flip the path back to its free left node.
    let right: R | undefined = target;
    while (right !== undefined) {
      const left: L | undefined = parentOfRight.get(right);
      if (left === undefined) break;
      const previous = matchOfLeft.get(left);
      matchOfLeft.set(left, right);
      matchOfRight.set(right, left);
      right = previous;
    }
  }
}
