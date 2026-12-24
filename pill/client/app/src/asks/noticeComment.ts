// A comment on a notice as the thread that posted it reads it (`NoticeCommentBox`): pure, for the tests.

/**
 * What it is about (the notice, and its file where it delivers one), then the member's words. A notice with no title is
 * "a notice": defensive, as no caller passes an empty title today (Notice Focus names it by its lead, its sheet by
 * "Notice"); kept so a comment never reads `notice ""`.
 */
export function formatNoticeComment(i: { title: string; deliverableName?: string | null; comment: string }): string {
  const title = i.title.trim().replace(/\s+/g, " ");
  const file = i.deliverableName?.trim() ?? "";
  const about = [title ? `notice "${title}"` : "a notice", file ? `file "${file}"` : ""].filter(Boolean).join(", ");
  return `Comment on ${about}:\n\n${i.comment.trim()}`;
}
