/**
 * After comment edit ends, decide which draft upload IDs to delete.
 * - cancel: drafts were never linked -> delete so they do not sit in Files (comment_id null)
 * - save: drafts were linked by PATCH -> must NOT delete (that was BUG: Save called cancel)
 */
export function draftUploadsToDeleteOnEditEnd(end: "save" | "cancel", draftAttachmentIds: string[]): string[] {
  if (end === "save") {
    return [];
  }
  return [...draftAttachmentIds];
}
