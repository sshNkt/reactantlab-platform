import { readdirSync, readFileSync, statSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"

/**
 * RL-39 (S4): the watch over the list of every place where the app reads or writes the database (`.from("table")` and `.rpc("name")`
 * in lib/**, app/**, components/**; the eval tool lib/reviews/eval is not the app). Each place has a CLASS:
 *   user     filtered by the user (or the user id is an argument of the call): covered by a case with two users and a CANARY in
 *            tests/isolation-reads.test.ts or tests/isolation-actions.test.ts;
 *   id-only  filtered only by an id that comes from the user's own rows (a ticket run id, a sprint run id): the isolation holds at the ENTRY
 *            POINT that hands the id over, listed in ID_ONLY below, covered through those entries; RL-50 will add the user filter;
 *   session  read by the client of the SESSION (row level security): tests/isolation-session.test.ts and supabase/tests/rl39_isolation_smoke.sql;
 *   content  the tables of the course (tickets, sprints, projects, personas): the same for everybody;
 *   system   webhooks, cron, the review worker, the AI journal, the rate pause: no id from a student's request.
 * A new or removed place makes this test red on purpose: classify it here, and for a `user` place add a case with the canary.
 */
type Klass = "user" | "id-only" | "session" | "content" | "system"
const INVENTORY: Record<string, Klass> = {
  "app/deleting/page.tsx|from:users": "session",
  "lib/account/gate.ts|from:users": "session",
  "lib/account/store.ts|from:users": "user",
  "lib/account/store.ts|rpc:users_claim_deletion": "user",
  "lib/account/store.ts|rpc:users_release_deletion": "user",
  "lib/account/store.ts|from:sprint_runs": "user",
  "lib/account/store.ts|from:projects": "content",
  "lib/account/store.ts|from:github_events": "system",
  "lib/account/store.ts|rpc:github_events_redact_expired": "system",
  "lib/account/store.ts|rpc:github_events_redact_orphans": "system",
  "lib/account/user-gone-server.ts|from:sprint_runs": "id-only",
  "lib/account/user-gone.ts|from:users": "user",
  "lib/ai/store.ts|rpc:reserve_ai_call": "system",
  "lib/ai/store.ts|rpc:finish_ai_call": "system",
  "lib/ai/store.ts|rpc:ai_month_spend": "system",
  "lib/auth/sync-profile.ts|from:users": "system",
  "lib/chat/store.ts|from:ticket_runs": "user",
  "lib/chat/store.ts|from:personas": "content",
  "lib/chat/store.ts|from:chat_messages": "id-only",
  "lib/chat/store.ts|from:ai_calls": "id-only",
  "lib/chat/store.ts|from:activity": "id-only",
  "lib/dashboard/load-sprint.ts|from:sprint_runs": "user",
  "lib/dashboard/load-sprint.ts|from:tickets": "content",
  "lib/dashboard/load-sprint.ts|from:sprints": "content",
  "lib/dashboard/load-sprint.ts|from:memories": "user",
  "lib/dashboard/load-sprint.ts|from:activity": "user",
  "lib/dashboard/session.ts|from:users": "session",
  "lib/dashboard/ticket-status-store.ts|from:ticket_runs": "user",
  "lib/dashboard/ticket-status-store.ts|from:reviews": "id-only",
  "lib/github/event-store.ts|rpc:claim_github_event_v2": "system",
  "lib/github/event-store.ts|from:github_events": "system",
  "lib/github/event-store.ts|from:sprint_runs": "system",
  "lib/github/event-store.ts|from:users": "system",
  "lib/github/rate-pause-store.ts|rpc:github_rate_pause_get": "system",
  "lib/github/rate-pause-store.ts|rpc:github_rate_pause_set": "system",
  "lib/memory/store.ts|from:personas": "content",
  "lib/memory/store.ts|from:ticket_blocks": "user",
  "lib/memory/store.ts|from:ticket_runs": "user",
  "lib/memory/store.ts|from:reviews": "user",
  "lib/memory/store.ts|from:activity": "user",
  "lib/memory/store.ts|from:memories": "user",
  "lib/memory/store.ts|rpc:upsert_memory": "user",
  "lib/projects/load-run.ts|from:sprint_runs": "session",
  "lib/projects/store.ts|from:sprint_runs": "user",
  "lib/projects/store.ts|from:users": "user",
  "lib/projects/store.ts|from:sprints": "content",
  "lib/retro/facts.ts|from:chat_messages": "user",
  "lib/retro/facts.ts|from:activity": "user",
  "lib/retro/facts.ts|from:reviews": "user",
  "lib/retro/facts.ts|from:ticket_blocks": "user",
  "lib/retro/load.ts|from:sprint_runs": "id-only",
  "lib/retro/load.ts|from:sprints": "content",
  "lib/retro/load.ts|from:retro_feedback": "id-only",
  "lib/retro/store.ts|from:sprint_runs": "user",
  "lib/retro/store.ts|from:retro_feedback": "user",
  "lib/retro/store.ts|rpc:start_next_sprint": "user",
  "lib/reviews/supabase-store.ts|rpc:review_upsert_for_grade": "system",
  "lib/reviews/supabase-store.ts|rpc:claim_review": "system",
  "lib/reviews/supabase-store.ts|from:reviews": "id-only",
  "lib/reviews/supabase-store.ts|from:activity": "system",
  "lib/reviews/supabase-store.ts|from:ticket_runs": "id-only",
  "lib/standup/store.ts|from:ticket_runs": "id-only",
  "lib/standup/store.ts|from:standups": "user",
  "lib/standup/store.ts|from:activity": "id-only",
  "lib/standup/store.ts|from:users": "id-only",
  "lib/tickets/read.ts|from:tickets": "content",
  "lib/tickets/read.ts|from:ticket_runs": "user",
  "lib/tickets/supabase-store.ts|from:sprint_runs": "user",
  "lib/tickets/supabase-store.ts|from:tickets": "content",
  "lib/tickets/supabase-store.ts|from:ticket_runs": "id-only",
  "lib/tickets/supabase-store.ts|from:activity": "id-only",
  "lib/tickets/supabase-store.ts|from:ticket_blocks": "system",
  "lib/tickets/supabase-store.ts|rpc:ticket_record_branch_head": "id-only",
  "lib/tickets/supabase-store.ts|rpc:ticket_link_pr": "id-only",
  "lib/tickets/supabase-store.ts|rpc:ticket_unlink_pr": "id-only",
  "lib/tickets/supabase-store.ts|rpc:ticket_apply_run": "id-only",
  "lib/tickets/supabase-store.ts|rpc:ticket_merge": "id-only",
  "lib/tickets/supabase-store.ts|rpc:ticket_apply_merged_run": "id-only",
  "lib/tickets/supabase-store.ts|rpc:sprint_settle": "id-only",
}
/** How many times each place occurs (a new query on the same table in the same file is a new place). */
const COUNTS: Record<string, number> = {
  "lib/account/store.ts|from:users": 5, "lib/auth/sync-profile.ts|from:users": 3, "lib/retro/store.ts|from:sprint_runs": 2, "lib/account/store.ts|from:sprint_runs": 2, "lib/chat/store.ts|from:chat_messages": 3, "lib/chat/store.ts|from:ai_calls": 2,
  "lib/github/event-store.ts|from:github_events": 2, "lib/github/event-store.ts|from:sprint_runs": 3, "lib/memory/store.ts|from:memories": 3, "lib/projects/store.ts|from:sprint_runs": 5,
  "lib/reviews/supabase-store.ts|from:reviews": 8, "lib/reviews/supabase-store.ts|from:ticket_runs": 2, "lib/standup/store.ts|from:standups": 4, "lib/standup/store.ts|from:activity": 2,
  "lib/tickets/supabase-store.ts|from:sprint_runs": 5, "lib/tickets/supabase-store.ts|from:ticket_runs": 8, "lib/tickets/supabase-store.ts|from:activity": 2,
}

/**
 * THE ID-ONLY EXCEPTIONS, in one place. Each reads or writes by an id (a ticket run, a sprint run, a review) without a filter by user:
 * the isolation holds because the ONLY callers get the id from the user's own rows or check it first. RL-50 adds the user filter and
 * shortens this list.
 *   how         the code that hands the id over (for the reader);
 *   tables      the places of the function: `from:<table>` / `rpc:<name>` in its file (the guard compares their number per place with COUNTS);
 *   entry       the name of that entry point as the test file spells it: the test file must contain `fn` or `entry`, a bare file is not enough;
 *   notCovered  "not covered, RL-50": no case here exercises this function (the reason is the text); it is not claimed to be covered.
 */
export type IdOnly = { file: string; fn: string; tables: string[]; entry: string; how: string; test: string; notCovered?: undefined } | { file: string; fn: string; tables: string[]; entry: string; how: string; test?: undefined; notCovered: string }
const ID_FN = "not covered, RL-50: reads or writes by an id taken from the run row; no case here calls it with two users"
const SQL_FN = "not covered, RL-50: a SQL function called with a ticket run id; the fake does not run SQL and the smoke tests do not call it with two users"
export const ID_ONLY: IdOnly[] = [
  { file: "lib/chat/store.ts", fn: "listHistory", tables: ["from:chat_messages"], entry: "loadChatView", how: "the Ticket page (id from loadSprintView) and sendChatMessage (after getTicket(userId, id))", test: "tests/isolation-reads.test.ts" },
  { file: "lib/chat/store.ts", fn: "usedMessages", tables: ["from:ai_calls"], entry: "loadChatView", how: "same as listHistory", test: "tests/isolation-reads.test.ts" },
  { file: "lib/chat/store.ts", fn: "hasChatInFlight", tables: ["from:ai_calls"], entry: "sendKaiMessageAction", how: "sendChatMessage after getTicket", test: "tests/isolation-actions.test.ts" },
  { file: "lib/chat/store.ts", fn: "recentTestRuns", tables: ["from:activity"], entry: "offerHelpAfterSecondRed", how: "the hook after a counted red run of the user's own ticket run", test: "tests/isolation-writers.test.ts" },
  { file: "lib/chat/store.ts", fn: "addKaiNote", tables: ["from:chat_messages"], entry: "offerHelpAfterSecondRed", how: "the same hook", test: "tests/isolation-writers.test.ts" },
  { file: "lib/chat/store.ts", fn: "addExchange", tables: ["from:chat_messages"], entry: "sendKaiMessageAction", how: "sendChatMessage after getTicket (the user id is the session's)", test: "tests/isolation-actions.test.ts" },
  { file: "lib/reviews/supabase-store.ts", fn: "findForHead", tables: ["from:reviews"], entry: "currentReview", how: "the ticket of loadSprintView", test: "tests/isolation-reads.test.ts" },
  { file: "lib/reviews/supabase-store.ts", fn: "listEarlierAnalyses", tables: ["from:reviews"], entry: "loadReviewScreen", how: "the ticket of loadSprintView", test: "tests/isolation-reads.test.ts" },
  { file: "lib/reviews/supabase-store.ts", fn: "findReusable", tables: ["from:reviews"], entry: "decideAi", how: "the review worker with the review row it claimed", test: "tests/isolation-review-worker.test.ts" },
  { file: "lib/reviews/supabase-store.ts", fn: "findPaidError", tables: ["from:reviews"], entry: "decideAi", how: "the review worker", test: "tests/isolation-review-worker.test.ts" },
  { file: "lib/reviews/supabase-store.ts", fn: "findPreviousAnalysis", tables: ["from:reviews"], entry: "decideAi", how: "the review worker", test: "tests/isolation-review-worker.test.ts" },
  { file: "lib/reviews/supabase-store.ts", fn: "loadTicket", tables: ["from:ticket_runs"], entry: "loadTicket", how: "the review worker (the id of a pending review)", test: "tests/isolation-review-worker.test.ts" },
  { file: "lib/reviews/supabase-store.ts", fn: "loadTicketContent", tables: ["from:ticket_runs"], entry: "loadTicketContent", how: "the review worker (content only, reviewer notes never reach a screen)", test: "tests/isolation-review-worker.test.ts" },
  { file: "lib/dashboard/ticket-status-store.ts", fn: "reviewStateForHead", tables: ["from:reviews"], entry: "ticket-status", how: "handleTicketStatus after findTicketRun(userId, code)", test: "tests/isolation-actions.test.ts" },
  { file: "lib/tickets/supabase-store.ts", fn: "getSprintRun", tables: ["from:sprint_runs"], entry: "loadSprintView", how: "findRun of loadSprintView (ids selected by user_id)", test: "tests/isolation-reads.test.ts" },
  { file: "lib/tickets/supabase-store.ts", fn: "listTicketRuns", tables: ["from:ticket_runs"], entry: "loadSprintView", how: "loadSprintView (the id of the user's run)", test: "tests/isolation-reads.test.ts" },
  { file: "lib/tickets/supabase-store.ts", fn: "recordBranchHead", tables: ["rpc:ticket_record_branch_head"], entry: "ticket_record_branch_head", how: "the webhook and the reconcile of the user's run", notCovered: SQL_FN },
  { file: "lib/tickets/supabase-store.ts", fn: "linkPr", tables: ["rpc:ticket_link_pr"], entry: "ticket_link_pr", how: "the webhook and the reconcile of the user's run", notCovered: SQL_FN },
  { file: "lib/tickets/supabase-store.ts", fn: "unlinkPr", tables: ["rpc:ticket_unlink_pr"], entry: "ticket_unlink_pr", how: "the webhook and the reconcile of the user's run", notCovered: SQL_FN },
  { file: "lib/tickets/supabase-store.ts", fn: "applyTestRun", tables: ["rpc:ticket_apply_run"], entry: "ticket_apply_run", how: "the webhook and the reconcile of the user's run", notCovered: SQL_FN },
  { file: "lib/tickets/supabase-store.ts", fn: "mergeTicket", tables: ["rpc:ticket_merge"], entry: "ticket_merge", how: "the webhook and the reconcile of the user's run", notCovered: SQL_FN },
  { file: "lib/tickets/supabase-store.ts", fn: "applyMergedRun", tables: ["rpc:ticket_apply_merged_run"], entry: "ticket_apply_merged_run", how: "the webhook and the reconcile of the user's run", notCovered: SQL_FN },
  { file: "lib/tickets/supabase-store.ts", fn: "settleSprint", tables: ["rpc:sprint_settle"], entry: "sprint_settle", how: "the webhook and the reconcile of the user's run", notCovered: SQL_FN },
  { file: "lib/tickets/supabase-store.ts", fn: "insertTicketRuns", tables: ["from:ticket_runs"], entry: "insertTicketRuns", how: "the webhook and the reconcile of the user's run (the id comes from the run row)", notCovered: ID_FN },
  { file: "lib/tickets/supabase-store.ts", fn: "recordBranch", tables: ["from:ticket_runs"], entry: "recordBranch", how: "the webhook and the reconcile of the user's run (the id comes from the run row)", notCovered: ID_FN },
  { file: "lib/tickets/supabase-store.ts", fn: "setBranch", tables: ["from:ticket_runs"], entry: "setBranch", how: "the webhook and the reconcile of the user's run (the id comes from the run row)", notCovered: ID_FN },
  { file: "lib/tickets/supabase-store.ts", fn: "isBranchObservationStale", tables: ["from:ticket_runs"], entry: "isBranchObservationStale", how: "the webhook and the reconcile of the user's run (the id comes from the run row)", notCovered: ID_FN },
  { file: "lib/tickets/supabase-store.ts", fn: "recordPush", tables: ["from:ticket_runs"], entry: "recordPush", how: "the webhook and the reconcile of the user's run (the id comes from the run row)", notCovered: ID_FN },
  { file: "lib/tickets/supabase-store.ts", fn: "markInProgress", tables: ["from:ticket_runs"], entry: "markInProgress", how: "the webhook and the reconcile of the user's run (the id comes from the run row)", notCovered: ID_FN },
  { file: "lib/tickets/supabase-store.ts", fn: "listUnpassedMerges", tables: ["from:ticket_runs"], entry: "listUnpassedMerges", how: "the webhook and the reconcile of the user's run (the id comes from the run row)", notCovered: ID_FN },
  { file: "lib/tickets/supabase-store.ts", fn: "listUnpassedPrNumbers", tables: ["from:activity"], entry: "listUnpassedPrNumbers", how: "the webhook and the reconcile of the user's run (the id comes from the run row)", notCovered: ID_FN },
  { file: "lib/tickets/supabase-store.ts", fn: "addActivity", tables: ["from:activity"], entry: "addActivity", how: "the webhook and the reconcile of the user's run (the id comes from the run row)", notCovered: ID_FN },
  { file: "lib/reviews/supabase-store.ts", fn: "update", tables: ["from:reviews"], entry: "update", how: "the review worker (the id of a review row it claimed)", notCovered: ID_FN },
  { file: "lib/reviews/supabase-store.ts", fn: "setLeaseUntil", tables: ["from:reviews"], entry: "setLeaseUntil", how: "the review worker (the id of a review row it claimed)", notCovered: ID_FN },
  { file: "lib/reviews/supabase-store.ts", fn: "listPendingIds", tables: ["from:reviews"], entry: "listPendingIds", how: "the review worker (the id of a review row it claimed)", notCovered: ID_FN },
  { file: "lib/standup/store.ts", fn: "addActivity", tables: ["from:activity"], entry: "ensureStandupsForRun", how: "ensureStandups for the same run", test: "tests/isolation-writers.test.ts" },
  { file: "lib/retro/store.ts", fn: "getRun", tables: ["from:sprint_runs"], entry: "retroFeedbackAction", how: "saveRetroFeedback compares run.user_id with the session user", test: "tests/isolation-actions.test.ts" },
  { file: "lib/projects/store.ts", fn: "completeRun", tables: ["from:sprint_runs"], entry: "startProject", how: "startProject with the run it reserved for the session user", test: "tests/isolation-writers.test.ts" },
  { file: "lib/standup/store.ts", fn: "listPending", tables: ["from:ticket_runs", "from:standups", "from:activity", "from:users"], entry: "ensureStandupsForRun", how: "ensureStandupsForRun(view.run.id) with the id of loadSprintView", test: "tests/isolation-writers.test.ts" },
  { file: "lib/standup/store.ts", fn: "insert", tables: ["from:standups"], entry: "ensureStandupsForRun", how: "ensureStandups for the same run", test: "tests/isolation-writers.test.ts" },
  { file: "lib/retro/load.ts", fn: "loadRetro", tables: ["from:sprint_runs", "from:retro_feedback"], entry: "loadRetro", how: "loadSprintView of the session user (run.id)", test: "tests/isolation-reads.test.ts" },
  { file: "lib/account/user-gone-server.ts", fn: "logUnlessRunGone", tables: ["from:sprint_runs"], entry: "logUnlessRunGone", how: "background callers with their own run id (only a log decision)", test: "tests/isolation-writers.test.ts" },
]

/**
 * THE `user` PLACES AND THEIR CASES. For each function that touches a `user` place: the case (by its exact name, found in the test files
 * below) that calls it with two users. `canary: false` = the case says `noCanary` (and gives the reason there); every other case is
 * switched against its CANARY. `why` instead of a case = no case, and the reason (not a student's request, or covered through another entry).
 */
type Cover = { place: string; fn: string; entry?: string; case?: string; canary?: false; why?: string }
const CASE_FILES = ["tests/isolation-reads.test.ts", "tests/isolation-actions.test.ts", "tests/isolation-writers.test.ts"]
const CRON = "cron: all users with a deletion mark; no student request and no user id from a request"
const USER_COVER: Cover[] = [
  { place: "lib/account/store.ts|from:users", fn: "getUser", case: "account store: getUser" },
  { place: "lib/account/store.ts|from:users", fn: "markStarted", case: "account store: markStarted" },
  { place: "lib/account/store.ts|from:users", fn: "markNeedsOwner", case: "account store: markNeedsOwner" },
  { place: "lib/account/store.ts|from:users", fn: "deleteUserRow", case: "account store: deleteUserRow" },
  { place: "lib/account/store.ts|from:users", fn: "listPending", why: CRON },
  { place: "lib/account/store.ts|rpc:users_claim_deletion", fn: "claim", case: "account store: claim (rpc users_claim_deletion)", canary: false },
  { place: "lib/account/store.ts|rpc:users_release_deletion", fn: "release", case: "account store: release (rpc users_release_deletion)", canary: false },
  { place: "lib/account/store.ts|from:sprint_runs", fn: "listRuns", case: "account store: listRuns" },
  { place: "lib/account/store.ts|from:sprint_runs", fn: "listPending", why: CRON },
  { place: "lib/account/user-gone.ts|from:users", fn: "isUserGone", case: "isUserGone (only B is marked: true only for B)" },
  { place: "lib/chat/store.ts|from:ticket_runs", fn: "getTicket", case: "chat store: getTicket (ticket run id of the other user as hostile input)" },
  { place: "lib/dashboard/load-sprint.ts|from:sprint_runs", fn: "findRun", case: "loadSprintView (active sprint)" },
  { place: "lib/dashboard/load-sprint.ts|from:memories", fn: "loadActivity", case: "loadActivity (feed with the notes of memory)" },
  { place: "lib/dashboard/load-sprint.ts|from:activity", fn: "loadActivity", case: "loadActivity (feed with the notes of memory)" },
  { place: "lib/dashboard/ticket-status-store.ts|from:ticket_runs", fn: "findTicketRun", case: "status endpoint store: findTicketRun" },
  { place: "lib/memory/store.ts|from:ticket_blocks", fn: "loadHistory", case: "memory store: loadHistory" },
  { place: "lib/memory/store.ts|from:ticket_runs", fn: "loadHistory", case: "memory store: loadHistory" },
  { place: "lib/memory/store.ts|from:reviews", fn: "loadHistory", case: "memory store: loadHistory" },
  { place: "lib/memory/store.ts|from:activity", fn: "loadHistory", case: "memory store: loadHistory" },
  { place: "lib/memory/store.ts|from:memories", fn: "listAll", case: "memory store: listAll" },
  { place: "lib/memory/store.ts|from:memories", fn: "loadActiveNotes", case: "loadActiveNotes" },
  { place: "lib/memory/store.ts|from:memories", fn: "deleteNote", case: "deleteNote (note id of the other user as hostile input)" },
  { place: "lib/memory/store.ts|rpc:upsert_memory", fn: "upsert", case: "memory store: upsert (rpc upsert_memory)", canary: false },
  { place: "lib/projects/store.ts|from:sprint_runs", fn: "findRun", case: "start store: findRun" },
  { place: "lib/projects/store.ts|from:sprint_runs", fn: "reserveRun", case: "startProject (reserveRun and completeRun for the acting user)", canary: false },
  { place: "lib/projects/store.ts|from:sprint_runs", fn: "completeRun", case: "completeRun (the run reserved for the acting user)", canary: false },
  { place: "lib/projects/store.ts|from:sprint_runs", fn: "setInviteStatus", case: "start store: setInviteStatus (repo id of the other user as hostile input)" },
  { place: "lib/projects/store.ts|from:sprint_runs", fn: "touchInviteChecked", case: "start store: touchInviteChecked (repo id of the other user)" },
  { place: "lib/projects/store.ts|from:users", fn: "getUser", case: "start store: getUser" },
  { place: "lib/retro/facts.ts|from:chat_messages", fn: "countQuestions", case: "retro facts: countQuestions" },
  { place: "lib/retro/facts.ts|from:activity", fn: "countRedRuns", case: "retro facts: countRedRuns" },
  { place: "lib/retro/facts.ts|from:reviews", fn: "loadReviewRows", entry: "loadRetro", case: "screen Retro: loadRetro" },
  { place: "lib/retro/facts.ts|from:ticket_blocks", fn: "loadBlockedRuns", case: "retro facts: loadBlockedRuns" },
  { place: "lib/retro/store.ts|from:sprint_runs", fn: "lastFinishedRun", case: "retro store: lastFinishedRun" },
  { place: "lib/retro/store.ts|from:sprint_runs", fn: "getRun", why: "id-only (listed in ID_ONLY)" },
  { place: "lib/retro/store.ts|from:retro_feedback", fn: "insertFeedback", entry: "retroFeedbackAction", case: "retroFeedbackAction (own finished sprint run)", canary: false },
  { place: "lib/retro/store.ts|rpc:start_next_sprint", fn: "startNext", case: "startNextSprintAction (no input: only the user of the session)" },
  { place: "lib/tickets/read.ts|from:ticket_runs", fn: "recordRead", case: "recordRead (code that both users have)" },
  { place: "lib/tickets/supabase-store.ts|from:sprint_runs", fn: "findActiveSprintRunForUser", case: "findActiveSprintRunForUser" },
  { place: "lib/tickets/supabase-store.ts|from:sprint_runs", fn: "findActiveSprintRun", why: "system: the webhook finds the run by the repository id" },
  { place: "lib/tickets/supabase-store.ts|from:sprint_runs", fn: "listActiveSprintRuns", why: "system: the cron over all active runs" },
  { place: "lib/tickets/supabase-store.ts|from:sprint_runs", fn: "getSprintRun", why: "id-only (listed in ID_ONLY)" },
  { place: "lib/tickets/supabase-store.ts|from:sprint_runs", fn: "claimReconcile", why: "id-only: the lease of a run the caller already holds; no data is returned" },
  { place: "lib/standup/store.ts|from:standups", fn: "loadStandups", case: "loadStandups" },
  { place: "lib/standup/store.ts|from:standups", fn: "markStandupsRead", case: "markStandupsRead" },
  { place: "lib/standup/store.ts|from:standups", fn: "listPending", why: "id-only (listed in ID_ONLY)" },
  { place: "lib/standup/store.ts|from:standups", fn: "insert", why: "id-only (listed in ID_ONLY)" },
]

const ROOTS = ["lib", "app", "components"]
const walk = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    if (path.startsWith("lib/reviews/eval")) return []
    return statSync(path).isDirectory() ? walk(path) : /\.tsx?$/.test(name) ? [path] : []
  })

/** `.from("t")`, `.rpc("f")` and the local wrapper `rpc("f", ...)` of lib/tickets/supabase-store.ts. */
const LITERAL = /(?:\.(from|rpc)|(?<![\w.])(rpc))\(\s*["'`]([A-Za-z_0-9]+)["'`]/g
/** The first argument is not a plain string (or the call is spread): the table or function cannot be classified by reading the text. */
const DYNAMIC = /(?<!\b(?:Array|Buffer|Object|Uint8Array|Promise|String|Number))\.(?:from|rpc)\(\s*(?!["'`][A-Za-z_0-9]+["'`])/g
/** The calls known to be dynamic, with the reason: their literal callers are scanned above. */
const DYNAMIC_OK: Record<string, number> = {
  "lib/tickets/supabase-store.ts": 1, // the wrapper `rpc(name, args)`: every caller passes a literal name, scanned as rpc:<name>
  "lib/github/rate-pause-store.ts": 1, // `.rpc(...args)` forwarding to the client: the two literal calls below it are scanned
}

function scan(): { found: Record<string, number>; dynamic: Record<string, number> } {
  const found: Record<string, number> = {}
  const dynamic: Record<string, number> = {}
  for (const file of ROOTS.flatMap(walk)) {
    const text = readFileSync(file, "utf8")
    for (const m of text.matchAll(LITERAL)) {
      const key = `${file}|${m[1] ?? m[2]}:${m[3]}`
      found[key] = (found[key] ?? 0) + 1
    }
    const n = [...text.matchAll(DYNAMIC)].length
    if (n > 0) dynamic[file] = n
  }
  return { found, dynamic }
}

const HOWTO = "Classify it in tests/isolation-guard.test.ts (INVENTORY and COUNTS); a `user` place needs a case with a canary in tests/isolation-reads.test.ts, an `id-only` place goes to ID_ONLY with its entry point."

describe("the inventory of database access (RL-39)", () => {
  const { found, dynamic } = scan()

  it("every place is classified, and nothing classified has disappeared", () => {
    const missing = Object.keys(found).filter((k) => !(k in INVENTORY))
    const stale = Object.keys(INVENTORY).filter((k) => !(k in found))
    expect(missing, `Unclassified database access. ${HOWTO}`).toEqual([])
    expect(stale, "Classified places that no longer exist: remove them from INVENTORY (and from the cases that covered them).").toEqual([])
  })

  it("the number of queries per file and table is as classified (a new query on a known table is a new place)", () => {
    const changed = Object.entries(found)
      .filter(([k, n]) => n !== (COUNTS[k] ?? 1))
      .map(([k, n]) => `${k}: ${n} (classified ${COUNTS[k] ?? 1})`)
    expect(changed, `The number of queries changed. ${HOWTO}`).toEqual([])
  })

  it("no database call has a table or function name that cannot be read from the text (a dynamic one is a guard error)", () => {
    const unexpected = Object.entries(dynamic).filter(([file, n]) => n !== (DYNAMIC_OK[file] ?? 0)).map(([file, n]) => `${file}: ${n} (allowed ${DYNAMIC_OK[file] ?? 0})`)
    expect(unexpected, "A .from()/.rpc() with a non-literal argument: use a literal, or add the file to DYNAMIC_OK with the reason.").toEqual([])
  })

  it("the id-only exceptions name functions that exist and tests whose text mentions the function or its entry point", () => {
    for (const e of ID_ONLY) {
      const text = readFileSync(e.file, "utf8")
      expect(text.includes(`${e.fn}(`), `${e.file} has no ${e.fn}: remove or rename the exception`).toBe(true)
      if (e.notCovered !== undefined) {
        expect(e.notCovered.startsWith("not covered, RL-50"), `${e.fn}: notCovered must say so`).toBe(true)
        continue
      }
      const tested = readFileSync(e.test, "utf8")
      expect(tested.includes(e.fn) || tested.includes(e.entry), `${e.test} mentions neither ${e.fn} nor ${e.entry}`).toBe(true)
    }
  })

  it("per place: the number of id-only exceptions is the number of queries there (a new function by id without an entry is red)", () => {
    const problems: string[] = []
    for (const e of ID_ONLY) for (const t of e.tables) if (!(`${e.file}|${t}` in INVENTORY)) problems.push(`${e.file} ${e.fn}: unknown place ${t}`)
    for (const [place, klass] of Object.entries(INVENTORY)) {
      if (klass !== "id-only") continue
      const have = ID_ONLY.filter((e) => e.tables.some((t) => `${e.file}|${t}` === place)).length
      const want = COUNTS[place] ?? 1
      if (have !== want) problems.push(`${place}: ${have} entries in ID_ONLY, ${want} queries. Add or remove an entry (a function that reads or writes by an id) in ID_ONLY.`)
    }
    const keys = ID_ONLY.map((e) => `${e.file}|${e.fn}`)
    if (new Set(keys).size !== keys.length) problems.push("a function is listed twice in ID_ONLY")
    expect(problems).toEqual([])
  })

  it("every `user` place has a function and a case with two users (a canary unless the case says why not), or a stated reason", () => {
    const texts = CASE_FILES.map((f) => readFileSync(f, "utf8"))
    /** The text of one case: from its `name:` to the next `name:` or the end of the list. */
    const fileOf = (name: string): string => texts.find((t) => t.includes(`name: "${name}"`)) ?? ""
    const block = (name: string): string | null => {
      for (const t of texts) {
        const at = t.indexOf(`name: "${name}"`)
        if (at < 0) continue
        const rest = t.slice(at + 1)
        const next = rest.indexOf('name: "')
        const end = rest.indexOf("\n]")
        const cut = [next, end].filter((n) => n >= 0)
        return rest.slice(0, cut.length > 0 ? Math.min(...cut) : undefined)
      }
      return null
    }
    const users = Object.entries(INVENTORY).filter(([, c]) => c === "user").map(([k]) => k)
    for (const place of users) expect(USER_COVER.some((c) => c.place === place), `${place} has no entry in USER_COVER`).toBe(true)
    const counted = users.flatMap((place) => {
      const have = USER_COVER.filter((c) => c.place === place).length
      const want = COUNTS[place] ?? 1
      return have === want ? [] : [`${place}: ${have} entries in USER_COVER, ${want} queries. Add or remove an entry for each function that queries here.`]
    })
    expect(counted).toEqual([])
    for (const c of USER_COVER) {
      expect(INVENTORY[c.place], `${c.place} is not a \`user\` place`).toBe("user")
      expect(readFileSync(c.place.split("|")[0], "utf8").includes(c.fn), `${c.place}: no function ${c.fn}`).toBe(true)
      expect((c.case === undefined) !== (c.why === undefined), `${c.place} ${c.fn}: either a case or a reason`).toBe(true)
      if (c.case === undefined) continue
      const text = block(c.case)
      expect(text, `${c.place} ${c.fn}: no case named "${c.case}"`).not.toBeNull()
      expect(fileOf(c.case).includes(c.fn) || (c.entry !== undefined && fileOf(c.case).includes(c.entry)), `${c.case}: its test file mentions neither ${c.fn} nor an entry point (set entry in USER_COVER)`).toBe(true)
      expect(text?.includes("noCanary:") ?? false, `${c.case}: noCanary must match canary: false in USER_COVER`).toBe(c.canary === false)
    }
  })
})
