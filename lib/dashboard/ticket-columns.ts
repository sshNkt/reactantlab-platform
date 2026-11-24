/**
 * Columns of `tickets` that the screens read. Never add the internal reviewer-notes column here: tests/ticket-content-guard.test.ts guards it.
 * The content tables have no RLS policies, so the only way to the browser is these lists in server code.
 */
export const TICKET_CONTENT_COLUMNS = "id, title, type, description, acceptance_criteria, branch_name, ai_tip"
