/** Pure helpers for Discussion @-mention compose. */

export type MentionPick = { userId: string; name: string };

/** Detect an active `@query` token ending at `cursor`. */
export function activeMentionQuery(
  text: string,
  cursor: number,
): { start: number; query: string } | null {
  const before = text.slice(0, cursor);
  const match = before.match(/(^|[\s])@([^\s@]*)$/);
  if (!match) return null;
  const query = match[2] ?? "";
  const start = before.length - query.length - 1;
  return { start, query };
}

/**
 * Outgoing mention IDs: only picks whose `@Name` token is still present in body.
 * Dedupes by userId; order follows first occurrence in `picks`.
 */
export function mentionIdsStillInBody(body: string, picks: MentionPick[]): string[] {
  const ids: string[] = [];
  for (const pick of picks) {
    if (body.includes(`@${pick.name}`) && !ids.includes(pick.userId)) {
      ids.push(pick.userId);
    }
  }
  return ids;
}

/**
 * Add a pick without duplicating userId. Name updates if the same user is re-picked.
 */
export function upsertMentionPick(prev: MentionPick[], next: MentionPick): MentionPick[] {
  const idx = prev.findIndex((p) => p.userId === next.userId);
  if (idx < 0) return [...prev, next];
  if (prev[idx]!.name === next.name) return prev;
  const copy = [...prev];
  copy[idx] = next;
  return copy;
}

export type MentionCandidate = {
  userId: string;
  name: string;
  email: string;
};

/**
 * Frontend autocomplete eligibility: project members excluding self.
 * Server remains authoritative (active + project-visible); this list is already
 * project-scoped via GET …/members.
 */
/**
 * Private topics mention participants only. Public topics keep the full project member list.
 * The server still rejects a mention that is not a participant.
 */
export function membersVisibleForMentions(
  members: MentionCandidate[],
  topic: { visibility: "public" | "private"; participantUserIds: string[] } | null,
): MentionCandidate[] {
  if (!topic || topic.visibility !== "private") return members;
  const allowed = new Set(topic.participantUserIds);
  return members.filter((member) => allowed.has(member.userId));
}

export function filterMentionCandidates(
  members: MentionCandidate[],
  opts: { selfUserId: string | null; query: string; limit?: number },
): MentionCandidate[] {
  const q = opts.query.trim().toLowerCase();
  const limit = opts.limit ?? 8;
  return members
    .filter((m) => m.userId !== opts.selfUserId)
    .filter((m) => !q || m.name.toLowerCase().includes(q) || m.email.toLowerCase().includes(q))
    .slice(0, limit);
}
