// Constants shared by scripts/rl13b-seed-sprint1.ts and scripts/rl13b-cleanup.ts (RL-13b).
// The seed works on the EXISTING owner account found by this GitHub login; it creates no user and signs nobody in.
export const TEST_LOGIN = "nktdev23";
// Marker of everything the seed created: its sprint run has this fake repository (no such repository exists on GitHub, no GitHub call is made).
// Another user cannot own it (trigger sprint_runs_repo_owner), so the marker identifies the seed run for sure.
export const SEED_REPO = "rl13b-seed/slotly-rl13b-seed";
export const SEED_REPO_ID = 913000013;
