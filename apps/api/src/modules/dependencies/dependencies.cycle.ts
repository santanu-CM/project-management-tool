export type DependencyEdge = {
  predecessorId: string;
  successorId: string;
};

/**
 * Returns true if adding pred -> succ would create a cycle in the
 * finish-to-start graph (edge = predecessor must finish before successor).
 * Walks existing edges from succ; if pred is reachable, the new edge closes a loop.
 */
export function wouldCreateCycle(
  edges: DependencyEdge[],
  predecessorId: string,
  successorId: string,
): boolean {
  if (predecessorId === successorId) {
    return true;
  }
  const adj = new Map<string, string[]>();
  for (const edge of edges) {
    const list = adj.get(edge.predecessorId);
    if (list) {
      list.push(edge.successorId);
    } else {
      adj.set(edge.predecessorId, [edge.successorId]);
    }
  }

  const stack = [successorId];
  const visited = new Set<string>();
  while (stack.length > 0) {
    const node = stack.pop()!;
    if (node === predecessorId) {
      return true;
    }
    if (visited.has(node)) {
      continue;
    }
    visited.add(node);
    const next = adj.get(node);
    if (next) {
      for (const id of next) {
        stack.push(id);
      }
    }
  }
  return false;
}
