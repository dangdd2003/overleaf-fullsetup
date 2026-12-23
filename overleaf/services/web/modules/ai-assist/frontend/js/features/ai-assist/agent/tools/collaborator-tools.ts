/** Writes to a comment thread, which manual mode asks about first. */
export const COMMENT_WRITE_TOOLS = new Set([
  'add_comment',
  'reply_comment',
  'resolve_comment',
])

/** Comments, tracked changes and version history. They run on the server. */
export const COLLABORATOR_TOOLS = new Set([
  ...COMMENT_WRITE_TOOLS,
  'list_comments',
  'list_reviews',
  'add_review',
  'list_history',
  'get_history_diff',
])
