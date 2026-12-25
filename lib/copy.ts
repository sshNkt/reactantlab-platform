// UI strings, kept out of markup for the future Russian locale.
// Source: ТЗ лендинг, blocks 0-4.
/** One source: the FAQ answer "Is the team real?" and the line under "Meet your team." on the Sprint 1 · Day 1 standup (RL-65). */
const TEAM_IS_AI = "Your teammates are AI. The code, the pull requests and the tests are real."
export const copy = {
  siteName: "ReactantLab",
  header: {
    nav: [
      { label: "How it works", href: "#how-it-works" },
      { label: "Features", href: "#features" },
      { label: "What you'll build", href: "#what-youll-build" },
      { label: "Roadmap", href: "#roadmap" },
      { label: "FAQ", href: "#faq" },
    ],
    joinBeta: "Join the beta",
    openMenu: "Open menu",
    closeMenu: "Close menu",
    mainNav: "Main navigation",
  },
  hero: {
    badge: "Private beta · January 2027",
    title: "Skip the tutorials. Start the job.",
    subtitle:
      "Join a startup team run by AI. Build a real product from a spec, ticket by ticket — in your own IDE, through real GitHub pull requests, with code review from your tech lead.",
    cta: "Join the beta",
    note: "Free during the beta · Invites go out in January.",
    secondary: "See how it works ↓",
  },
  // SLOT-103 mockup. Title, statuses, roles: ТЗ / design system.
  ticket: {
    code: "SLOT-103",
    title: "Create a booking",
    criteriaLabel: "Acceptance criteria", // design system sample string
    criteria: [
      { text: "POST /bookings creates a booking for a free slot" },
      { text: "Invalid input returns 400 with field errors" },
      { text: "A taken slot returns 409 Conflict" },
    ],
    // ТЗ: "expected 409 Conflict, got 201"
    failDetail: "expected 409 Conflict, got 201",
    comment:
      "Double booking still goes through. Add a unique constraint on the slot, not just a check in the handler.",
    approvedComment: "Unique constraint is in. Approved.",
    changesRequested: "Changes requested",
    approved: "Approved",
  },
  status: {
    passed: "Passed",
    failed: "Failed",
    running: "Running",
    inProgress: "In progress",
    approved: "Approved",
    changesRequested: "Changes requested",
  },
  personas: {
    ana: { name: "Ana", role: "Tech Lead" },
    kai: { name: "Kai", role: "Engineer" },
    noor: { name: "Noor", role: "PM" },
  },
  idea: {
    title: "Courses teach the syntax. Your first job expects the rest.",
    left: {
      title: "What courses give you",
      items: [
        "Small exercises in an empty file",
        "A green check when the answer matches",
        "Videos to watch",
        "AI tools explained, not used",
      ],
    },
    right: {
      title: "What your first job expects",
      items: [
        "A codebase you didn't write, with rules you didn't choose",
        "A ticket, a pull request and a reviewer who asks for changes",
        "Standups, sprints and a team that remembers how you work",
        "AI assistants used well, inside a team",
      ],
    },
    closing:
      "ReactantLab is the gap between the two. You don't learn about the job. You do it, with a team that reviews your work.",
  },
  pillars: {
    srTitle: "How ReactantLab is different",
    items: [
      {
        title: "Build a product, not exercises.",
        text: "You get a spec and a repo your tech lead set up. Ticket by ticket, you build a working booking service from the database to the screen.",
      },
      {
        title: "Real tools, real loop.",
        text: "Your IDE, your terminal, GitHub branches and pull requests. Tests run on every push, and nothing merges without review.",
      },
      {
        title: "AI is part of the job.",
        text: "Use Cursor or Claude Code like you would at work. Your team shows you how to steer them: one practical tip with every ticket.",
      },
    ],
  },
  how: {
    title: "One ticket a day. One sprint at a time.",
    stepsLabel: "Steps of a day",
    steps: [
      {
        title: "Morning standup.",
        text: "Your tech lead hands you today's ticket.",
      },
      {
        title: "Pick up the ticket.",
        text: "A short brief, clear acceptance criteria, a link to the spec.",
      },
      {
        title: "Push a pull request.",
        text: "Build it in your IDE, push a branch, open a PR. Tests run in seconds.",
      },
      {
        title: "Get reviewed, then merge.",
        text: "Green tests and an approval from your tech lead, and it's yours to merge.",
      },
    ],
    // Step 1 fragment, from ТЗ
    standupLine: "Today it's SLOT-102: free slots for a day. Spec is linked in the ticket.",
    // Step 2-4 fragments, from ТЗ
    stepTicket: "SLOT-102",
    stepBranch: "feat/slot-102",
    stepPassedCount: "3 of 3 passed",
    stepApprovedLine: "Ana approved these changes",
    // Step fragments, from ТЗ block 4
    standupLine2: "Start from the working hours in the spec. Breaks are where it gets tricky.",
    ticketTitle: "Show free time slots",
    ticketDescription: "Clients pick a day and see the times they can book.",
    ticketCriteria: [
      "Slots follow the salon's working hours",
      "Booked times are not shown",
      "Breaks between appointments are respected",
    ],
    ticketSpec: "Spec: Booking › Free slots",
    stepBase: "main",
    prTitle: "Show free time slots for a day",
    reviewComment: "Clean split between the query and the screen. Merge when ready.",
    footer:
      "Three tickets make a sprint. The sprint ends with a retro: what you shipped, what slowed you down, and one thing to work on next.",
  },
  // Source: ТЗ лендинг, blocks 5-9.
  features: {
    title: "Everything a real team has. Nothing a course does.",
    items: [
      { icon: "users", title: "AI teammates with memory", text: "A tech lead, an engineer and a PM who remember your strengths and the things you keep missing." },
      { icon: "coffee", title: "Daily standup", text: "Every ticket starts with your team: today's priority, a hint, and why it matters." },
      { icon: "file-text", title: "A spec, not a puzzle", text: "A real product brief, screens, API and data model. Every ticket points to the part it needs." },
      { icon: "git-pull-request", title: "Real GitHub pull requests", text: "Your branch, your PR, protected main. The full loop from first commit to merge." },
      { icon: "list-checks", title: "Tests that speak the ticket", text: "When a test fails, you see which acceptance criterion broke and what was expected." },
      { icon: "message-square-code", title: "Code review in your PR", text: "Your tech lead comments on the actual diff: edge cases, structure, readability." },
      { icon: "messages-square", title: "Ask Kai", text: "Stuck? Your teammate points you the right way — a question, a direction, a small hint. Never the whole answer." },
      { icon: "flag", title: "Sprint retro", text: "What you shipped, how many tries it took, and one thing to work on next." },
    ],
    // Mini illustrations, from ТЗ block 5
    illustrations: {
      memory: "Remembers: you skip edge cases with dates",
      standup: "Priority: SLOT-102. Hint: start from working hours.",
      spec: "Spec · Booking › Free slots",
      prOpen: "Open",
      testFail: "A taken slot returns 409 Conflict",
      testDetail: "expected 409 Conflict, got 201",
      diff: "+ if (slot.isTaken) return conflict()",
      reviewComment: "What if two requests arrive at once?",
      kai: "Look at how the test books the second slot. What's different?",
      retro: ["Sprint 1 · 3 tickets shipped", "SLOT-103 · 2 tries", "Next: write the edge case first"],
    },
  },
  product: {
    title: "It looks like work, because it is.",
    tabs: [
      { value: "standup", label: "Standup", caption: "Your team knows what you did yesterday." },
      { value: "ticket", label: "Ticket", caption: "Criteria, progress and test results in one place." },
      { value: "review", label: "Review", caption: "Real comments on your real pull request." },
    ],
  },
  build: {
    title: "Your first project: Slotly.",
    text: "A booking service for small salons and studios. Your tech lead has set up the repo; the product is yours to build. By the end, clients can find a free slot, book it, sign in, and reschedule.",
    sprints: [
      {
        title: "Sprint 1 · First booking, end to end",
        items: [
          "Fix a bug left by the last developer",
          "Show free time slots",
          "Create a booking, no double-booking",
        ],
      },
      {
        title: "Sprint 2 · Clients manage their bookings",
        items: [
          "Sign-in and “My bookings”",
          "Review a teammate's pull request",
          "Rescheduling with a 2-hour rule",
        ],
      },
    ],
    stack: ["Next.js", "TypeScript", "SQLite", "Frontend + backend"],
  },
  team: {
    title: "Meet your team.",
    members: [
      { persona: "ana", name: "Ana", role: "Tech Lead", text: "Runs standup, hands out tickets, reviews every pull request." },
      { persona: "kai", name: "Kai", role: "Engineer", text: "Sits next to you. Ask him when you're stuck; he'll point the way, not do it for you." },
      { persona: "noor", name: "Noor", role: "PM", text: "Knows why each feature matters to the people who'll use it." },
    ],
    chat: [
      { persona: "ana", text: "Your PR for SLOT-103 is up. Two comments, both about the booking constraint." },
      { persona: "kai", text: "Stuck on the 409? Check what the database says about duplicates. The answer is there." },
      { persona: "noor", text: "Double bookings cost salons real clients. This fix matters more than it looks." },
    ],
    memoryLead: "They remember how you work.",
    memoryText:
      "Your team notices what you're good at and what you keep missing, and brings it up next time. You can see and delete anything they remember.",
  },
  audience: {
    title: "Made for your first step into a team.",
    items: [
      { title: "Just finished a course", text: "Turn what you learned into real reps: a spec, a codebase, a reviewer." },
      { title: "Self-taught or switching careers", text: "Show yourself you can work the way teams work, not just solve puzzles." },
      { title: "Junior without team experience", text: "Practice the loop of tickets, pull requests and review before it counts." },
    ],
    notFor: "Not for you if you've never written code, or you're looking for algorithm drills.",
  },
  roadmap: {
    title: "Where we're going.",
    items: [
      { title: "Private beta", badge: "January 2027", text: "Slotly, two sprints, invite-only." },
      { title: "More projects and stacks", badge: "Next", text: "New products to build, from APIs to full apps." },
      { title: "Designs from real designers", badge: "Next", text: "Tickets with Figma mockups, the way product teams hand off work." },
      { title: "Defend your code", badge: "Planned", text: "Your tech lead asks why you built it that way, and you answer." },
      { title: "More languages", badge: "Planned", text: "The full platform and tickets in other languages, starting with Russian." },
    ],
    note: "Priorities follow what beta testers tell us.",
  },
  faq: {
    title: "Frequently asked questions",
    items: [
      { q: "Is it free?", a: "Yes, the whole beta is free." },
      { q: "What do I need?", a: "A GitHub account and Node.js on your machine — or just a browser, with GitHub Codespaces." },
      { q: "How much do I need to know?", a: "Some JavaScript or TypeScript. You don't need team experience; that's what you get here." },
      { q: "Can I use AI tools?", a: "Yes. Learning to use them well is part of the point." },
      { q: "Is my code public?", a: "Yes. Your repository and pull requests live in a public GitHub organization." },
      { q: "How long does a sprint take?", a: "At your own pace, with no deadlines." },
      { q: "Is the team real?", a: TEAM_IS_AI },
      { q: "When does the beta start?", a: "Invites go out from January 11, 2027, in small groups." },
    ],
  },
  join: {
    title: "Your first ticket is waiting.",
    text: "The beta is free and invite-only. Leave your email and we'll send your invite when your group opens in January.",
  },
  footer: {
    legal: "© 2026 ReactantLab · Built by Nikita",
    data: "We store your email only to send your invite.",
  },
} as const

// Dashboard /app strings. Approved by the owner; source: ТЗ дашборд (Obsidian).
export const appCopy = {
  startButton: "Start project",
  startingButton: "Starting…",
  startError: "Couldn't start the project. Try again.",
  repoLabel: "Repository",
  inviteLabel: "Invite",
  invitePending: "pending",
  inviteAccepted: "accepted",
  inviteHint: "Accept the invite to get access to the repository.",
  inviteLink: "Accept the invite",
  inviteExpired: "expired",
  resendHint: "Your invite expired or was declined. Send a new one to get access.",
  resendButton: "Resend invite",
  resendingButton: "Sending…",
  resendError: "Couldn't send the invite. Try again in a minute.",
} as const

// Dashboard shell and screens (P4). Source: ТЗ дашборд, "Тексты каркаса дашборда (P4)" and
// "Структура экранов дашборда" (Obsidian). Verbatim; persona texts come from `copy.team`.
// Prefix of the Work on next note of Noor and of its screen text (one string for both).
const NEXT_SPRINT_PREFIX = "Next sprint — "

export const dashboardCopy = {
  nav: {
    label: "Dashboard",
    home: "Home",
    board: "Board",
    ticket: "Ticket",
    standup: "Standup",
    team: "Team",
    retro: "Retro",
    project: "Project",
    settings: "Settings",
    accountSettings: "Account settings",
    openMenu: "Open menu",
    closeMenu: "Close menu",
    signOut: "Sign out",
  },
  nextStep: {
    title: "Next step",
    waiting: "Your access isn't open yet. We'll let you know when it opens.",
    waitingWithGroup: "Your access isn't open yet. We'll post in the beta Telegram group when it opens.",
    joinTelegram: "Join the Telegram group",
    startIntro: "You're the new junior developer at Slotly, a booking app for salons.",
    startSprint: "Sprint 1 · First booking, end to end",
    // RL-66 (ТЗ дашборд, «Главная — приветствие»): the welcome dialog before the project starts.
    welcome: {
      open: "How it works",
      next: "Next",
      back: "Back",
      skip: "Skip",
      finish: "Let's start",
      slides: [
        { title: "Welcome to Slotly", text: "You're the new junior developer on a small team. You'll build a real product, one ticket at a time." },
        { title: "How a ticket works", text: "Read the ticket, write the code on your computer, push it to GitHub. Tests check it, Ana reviews it, you merge it." },
        { title: "Before you start", text: "You need Git, Node.js 24 and a code editor, such as VS Code or Cursor." },
      ],
    },
    standup: "Your team is waiting at standup.",
    joinStandup: "Join standup",
    continueTicket: (ticket: string) => `Continue ${ticket}.`,
    openTicket: "Open ticket",
    testsRunning: (ticket: string) => `Tests are running on ${ticket}.`,
    testsPassed: (ticket: string) => `${ticket} passed the tests.`,
    testsDidntRun: (ticket: string) => `Tests didn't run on ${ticket}.`,
    // RL-30 (ТЗ дашборд, «Блокировки secret_in_code и diff_outside_ticket»): one text per reason of the block; "didn't count" for all three.
    testsBlocked: {
      tests_or_ci_modified: "The tests didn't count: this pull request changes test or CI files. Restore them and push again.",
      secret_in_code: "The tests didn't count: this pull request adds a secret or key. Remove it, revoke the key and push again.",
      diff_outside_ticket: (ticket: string) => `The tests didn't count: this pull request changes files outside ${ticket}. Revert them and push again.`,
    },
    testsFailed: (failed: number, total: number) => `Tests failed: ${failed} of ${total}`,
    seeResults: "See results",
    approved: (ticket: string) => `Ana approved ${ticket}. You can merge.`,
    // Same line as dashboardCopy.ticket.reviewGaveUp (ТЗ дашборд, "Ревью Ana не состоялось"): Home, state "the review did not happen".
    reviewGaveUp: "Ana couldn't review this commit. Push a new commit to try again.",
    mergeOnGithub: "Merge on GitHub",
    sprintDone: (sprint: number) => `Sprint ${sprint} is done.`,
    openRetro: "Open retro",
    allDone: "Both sprints are done.",
    viewWork: "View your work",
  },
  home: {
    project: "Slotly",
    repository: "Repository",
    sprint: "Sprint",
    day: "Day",
    board: "Board",
    projectSpec: "Project spec",
    activityTitle: "Recent activity",
    activityEmpty: "Your activity will show up here.",
  },
  // Feed lines (ТЗ дашборд: «Главная», «Дополнения P6»). The row stores the kind and parameters, the text is made here.
  activity: {
    sprintStarted: (sprint: number) => `Sprint ${sprint} started`,
    joined: (repo: string) => `You joined ${repo}`,
    branchPushed: (branch: string) => `You pushed ${branch}`,
    prOpened: (pr: number, ticket: string) => `You opened PR #${pr} for ${ticket}`,
    // RL-14: PR that Kai (the GitHub App) opened for a code_review ticket (ТЗ дашборд, «PR Kai в тикете code_review»).
    kaiPrOpened: (pr: number, ticket: string) => `Kai opened PR #${pr} for ${ticket}`,
    prNotLinked: (pr: number, ticket: string, after: string) => `PR #${pr} isn't linked: ${ticket} opens after ${after}`,
    testsResult: (passed: number, total: number, ticket: string) => `Tests: ${passed} of ${total} passed on ${ticket}`,
    testsBuildFailed: (ticket: string) => `Tests couldn't run on ${ticket}: the project doesn't build`,
    testsNoReport: (ticket: string) => `Tests didn't report on ${ticket}`,
    testsBlocked: (ticket: string) => `Tests not counted on ${ticket}: tests or CI changed`,
    // RL-30: the feed line of the other two reasons of a block.
    testsBlockedSecret: (ticket: string) => `Tests not counted on ${ticket}: secret or key in the code`,
    testsBlockedOutside: (ticket: string) => `Tests not counted on ${ticket}: files outside the ticket changed`,
    merged: (ticket: string) => `${ticket} merged · ticket done`,
    mergedUnpassed: (pr: number) => `PR #${pr} merged without passing tests`,
    sprintDone: (sprint: number) => `Sprint ${sprint} is done.`,
    // RL-10 (ТЗ дашборд, лента: «Standup»).
    standupPosted: "Ana posted today's standup",
    // RL-09 (ТЗ дашборд, лента: «Ревью»): only the approve is written, never "requested changes".
    reviewApproved: (ticket: string) => `Ana approved ${ticket}`,
    // RL-11 (ТЗ дашборд, «Память команды»): the note starts with a lower-case letter (done in lib/dashboard/feed.ts).
    memoryNoted: (persona: string, note: string) => `${persona} noted: ${note}`,
  },
  // RL-11: texts of the team memory notes (ТЗ дашборд, «Память команды», approved by the owner 27.11.2026). Only these templates, ticket codes,
  // numbers and our own criterion names go into a note: never a student's text.
  memory: {
    rubrics: {
      edge_cases: { workOn: "Check edge cases: empty and boundary inputs slip through", strength: "You handle edge cases well" },
      structure: { workOn: "Keep functions small: some of yours do too much", strength: "You structure code cleanly" },
      readability: { workOn: "Use clearer names to make your code easier to follow", strength: "You write code that's easy to read" },
      robustness: { workOn: "Add error handling and input checks", strength: "You handle errors and bad input well" },
      fits_codebase: { workOn: "Follow the project conventions more closely", strength: "Your code fits the project conventions" },
    },
    blockTestsOrCiModified: "You changed test or CI files in a PR. Leave them as they are",
    blockSecretInCode: "You committed a secret or key. Keep keys in environment variables, never in code",
    blockDiffOutsideTicket: "You changed files outside the ticket. Keep each PR to its own ticket",
    redRuns: (n: number, ticket: string) => `${n} red runs on ${ticket}: run the tests locally before you push`,
    chatRed: (criterion: string, ticket: string) => `You got stuck on "${criterion}" in ${ticket}: read the expected and got lines first`,
    firstTry: (ticket: string) => `You shipped ${ticket} on the first try`,
  },
  // The PR that Kai opens in the student's repository (ТЗ дашборд, «PR Kai в тикете code_review», approved 2026-11-26). The body is three lines.
  kaiPr: {
    title: (code: string) => `${code}: Cancel a booking from its page`,
    body: [
      "Adds booking cancellation: a Cancel button on the booking page (`/my-bookings/{id}`) and `POST /api/bookings/{id}/cancel`.",
      "I checked it by hand: after the click the booking shows Cancelled.",
      "Can you review it and push your fixes straight to this branch?",
    ],
    commitMessage: "feat: cancel booking from booking page",
    authorName: "Kai",
  },
  ticketStatus: {
    done: "Done",
    inReview: "In review",
    inProgress: "In progress",
    todo: "To do",
  },
  board: {
    columns: { todo: "To Do", inProgress: "In Progress", inReview: "In Review", done: "Done" },
    opensAfter: "Opens after",
    empty: "Nothing here yet.",
    types: { "bug-fix": "Bug fix", feature: "Feature", "code-review": "Code review" },
    tests: { passed: "Passed", failed: "Failed", running: "Running", error: "Error" },
  },
  ticket: {
    // RL-07 (ТЗ дашборд, "Пустые состояния живого прохождения"): before the project starts. `emptyLink` is the link inside the sentence.
    emptyBefore: "No ticket yet. Start your project on ",
    emptyLink: "Home",
    emptyAfter: " to get your first one.",
    // RL-55 (ТЗ дашборд, «Тикет», финал тикета): a Done ticket; `ticket` is its code. The sprint-end variants reuse `nextStep`.
    finale: {
      done: (ticket: string) => `${ticket} is done.`,
      next: (ticket: string) => `Next ticket → ${ticket}`,
    },
    // RL-66 (ТЗ дашборд, «Гид первого тикета»): the guide of the first ticket of Sprint 1. Commands are built in `lib/dashboard/first-ticket-guide.ts`.
    guide: {
      stepOf: (n: number, total: number) => `${n} of ${total}`,
      next: "Done, next",
      back: "Back",
      skip: "Skip the guide",
      show: "Show the guide",
      steps: [
        { title: "Get the code", text: "Clone your repository, then open the folder in your editor." },
        { title: "Run the app", text: "Install and start it. You need Node.js 24." },
        { title: "Look around", text: "Open http://localhost:3000. This is the app you'll work on." },
        { title: "Create your branch", text: "Keep the app running. Open a second terminal in the same folder." },
        { title: "Find the problem", text: "Open http://localhost:3000/services. Keratin treatment and Hot stone massage are archived: the salon no longer offers them, but clients still see them. Then open app/services/page.tsx and find where the list comes from. Stuck? Ask Kai." },
        { title: "Commit and push", text: "Save your work and send it to GitHub. This page updates by itself." },
      ],
    },
    // RL-66 (ТЗ дашборд, «Карточка шага после push»): cards on the PR, Tests and Merge steps. Order = card numbers 1..5.
    stepCard: {
      cards: [
        {
          title: "Open a pull request",
          text: "Your code is on GitHub. A pull request shows your changes to the team, so they can be tested and reviewed. Check the changes, click Create pull request, then come back here.",
        },
        { title: "Tests are running", text: "This can take a few minutes. The results show up here by themselves." },
        { title: "Some tests failed", text: "See the failed criteria below. Fix the code, then commit and push to the same branch. Your pull request updates by itself." },
        { title: "Tests passed", text: "Ana is reviewing your pull request. Her comments show up below." },
        { title: "Merge your pull request", text: "Tests passed and your pull request is approved. On GitHub, click Merge pull request, then Confirm merge." },
      ],
      openPr: "Open a pull request",
      openExisting: "Open pull request",
      fixCommands: (code: string) => ["git add .", `git commit -m "${code}: fix failing tests"`, "git push"],
    },
    steps: { read: "Read", branch: "Branch", push: "Push", pr: "PR", tests: "Tests", merge: "Merge" },
    branchHint: "Create the ticket branch:",
    // Hints of the current step (ТЗ дашборд, «Дополнения P6, вторая порция»). Push shows the command below the text.
    pushHint: "Push your branch:",
    prHint: "Open a pull request for your branch on GitHub.",
    testsHint: "Tests run on every push. Results show up here.",
    mergeHint: "Tests passed. Merge the pull request on GitHub.",
    // code_review tickets (RL-14): Kai opens the PR, the student gets his branch, fixes it and approves. Texts: ТЗ дашборд, «PR Kai в тикете code_review».
    kaiHints: {
      branch: "Kai is opening a pull request for this ticket. It shows up here in a minute.",
      push: "Get Kai's branch, fix the failing criteria and push:",
      merge: "Tests passed. Approve Kai's pull request on GitHub, then merge it.",
    },
    prState: { open: "Open", merged: "Merged" },
    copy: "Copy",
    copied: "Copied",
    criteria: "Acceptance criteria",
    notRun: "not run yet",
    // RL-27, approved by the owner 2026-12-01 (ТЗ дашборд, «Тикет»): the word of a criterion under the plaque of a block.
    notCounted: "not counted",
    passed: "passed",
    failed: "failed",
    skipped: "skipped",
    // Notices above the test results (ТЗ дашборд, «Дополнения P6»). `number` is the digits of the current ticket.
    notices: {
      mergedUnpassed: "Merged without passing tests. Fix it in a new PR.",
      buildFailed: "The project doesn't build. Fix the build and push again.",
      testsNotRun: "Tests didn't run. Push again or view logs on GitHub.",
      testsOrCiChanged:
        "This PR changes tests or CI settings. Revert the changes in .github/, tests/, package.json and package-lock.json, then push again.",
      // RL-68: protected files known (`paths`: the first five and "and {k} more"); the commands go under the text, only when all files are in main.
      protectedFiles: (paths: string) => `Your tests ran, but they don't count: this pull request changes protected files: ${paths}. Restore them and push again.`,
      restoreCommands: (paths: string) => ["git fetch origin", `git checkout origin/main -- ${paths}`, 'git commit -m "Restore protected files"', "git push"],
      // RL-30. `path`: the first file with a secret (and "and {k} more"); `paths`: the first five files outside the ticket (and "and {k} more").
      // No `block_detail` (or no paths): no path and no list (owner, 01.12.2026).
      secretInCodeNoFiles: "This PR adds a secret or key. Deleting it isn't enough: the key stays in the Git history. Revoke the key, remove it from the code and push again.",
      diffOutsideTicketNoFiles: (ticket: string) => `This PR changes files outside ${ticket}. Revert them or move them to another branch, then push again.`,
      secretInCode: (path: string) => `This PR adds a secret or key in ${path}. Deleting it isn't enough: the key stays in the Git history. Revoke the key, remove it from the code and push again.`,
      diffOutsideTicket: (n: number, ticket: string, limit: number, paths: string) =>
        `This PR changes ${n} files outside ${ticket} (limit ${limit}): ${paths}. Revert them or move them to another branch, then push again.`,
      andMore: (k: number) => `and ${k} more`,
      noTestsKai: (code: string) => `No tests ran for this ticket. Keep ${code} in the pull request title and push again.`,
      noTests: (prefix: string, number: string) => `No tests ran for this ticket. Name your branch ${prefix}-${number}-… and push again.`,
    },
    viewLogs: "View logs on GitHub",
    pullRequest: "Pull request",
    reviewApproved: "Approved",
    reviewChanges: "Changes requested",
    rubrics: {
      edgeCases: "Edge cases",
      structure: "Structure",
      readability: "Readability",
      robustness: "Robustness",
      fitsCodebase: "Fits the codebase",
    },
    levels: { good: "Good", improve: "Could improve", attention: "Needs attention" },
    advisory: "Advisory: These don't block your merge. Tests do.",
    earlierReviews: "Earlier reviews",
    aiTip: "AI tip",
    commands: "Commands",
    // RL-15 (ТЗ дашборд, «Дополнения P6», Kai/SLOT-202): the reset instruction in the Commands panel.
    startOver: {
      title: "Start this ticket over",
      explainer:
        "This resets your branch to main. Uncommitted changes and commits on this branch will be lost. Your pull request closes, so open a new one after you push. Your attempts and reviews so far still count.",
      codeReview: "This ticket works on Kai's pull request, so it can't be started over. Push your fixes to Kai's branch instead.",
    },
    codespace: "Open in a Codespace",
    askKai: "Ask Kai",
    close: "Close",
    chatPlaceholder: "Ask Kai about this ticket",
    chatLimit: "Kai is busy. Try the spec or the tests.",
    // RL-10, approved by the owner 2026-11-26 (ТЗ дашборд, «Тикет»).
    chatEmpty: "Stuck on the spec, a test or an error? Ask Kai.",
    // RL-09 step 0, approved by the owner 2026-11-26 (ТЗ дашборд, «Тикет»): a Done ticket's chat is read-only.
    chatClosed: "This ticket is done. Ask Kai on your current ticket.",
    chatError: "Kai couldn't answer just now. Try again in a minute.",
    // RL-32, approved by the owner 2026-11-27 (ТЗ дашборд, «Тикет»): the line under a sent message, the mark and the button of a message that did not go.
    kaiTyping: "Kai is typing…",
    notSent: "Not sent.",
    retry: "Retry",
    twoRedRuns: "Two red runs in a row — happens to everyone. Want to go through the failing test together? Ask me here.",
    // RL-09 (ТЗ дашборд, «Тикет»), approved by the owner 2026-11-27.
    reviewing: "Ana is reviewing your pull request…",
    // RL-31 (ТЗ дашборд, «Тикет», строка «Results updated»), approved by the owner 2026-11-27: announced to screen readers when polling refreshed the page.
    resultsUpdated: "Results updated",
    reviewGaveUp: "Ana couldn't review this commit. Push a new commit to try again.",
    reviewTooBig: "This change is too big to review. Smaller pull requests are easier to review.",
    reviewLimit: "Ana has reviewed this ticket 5 times. Get the tests green — the bot will approve on passing tests.",
    aiOffline: "The AI team is offline for now. Tests and merges still work.",
    messagesLeft: "messages left",
    testSummary: (passed: number, total: number, time: string, attempt: number) =>
      `${passed} of ${total} passed · run ${time} · attempt ${attempt}`,
    prLabel: (number: number) => `PR #${number}`,
  },
  standup: {
    title: "Standup",
    day: "Day",
    sprint: "Sprint",
    openTicket: "Open today's ticket",
    earlier: "Earlier standups",
    empty: "No standups yet. Your team checks in here once you start shipping tickets.",
    teamIsAi: TEAM_IS_AI,
    // Added to Ana's reply in Sprint 2 · Day 1 at display time (ТЗ дашборд, "Standup", RL-13b). `note` is the source text, first letter lowercase.
    fromRetro: (note: string) => `From the retro — ${note}`,
  },
  team: {
    remembers: "Remembers",
    kinds: { strength: "Strength", "work-on": "To work on" },
    empty: "Nothing yet. Your team learns how you work as you ship tickets.",
    explainer:
      "Your team uses these notes in standups and reviews. Delete anything you don't want them to remember.",
    delete: "Delete",
    confirmDelete: "Delete this note?",
    cancel: "Cancel",
    // RL-11 (ТЗ дашборд, Команда): the note comes back in place.
    deleteError: "Couldn't delete this note. Try again.",
    askKai: "Ask Kai",
  },
  retro: {
    sprint: "Sprint",
    notFinished: "Retro opens when every ticket in the sprint is merged.",
    shipped: "shipped",
    merged: "merged",
    tries: (count: number) => (count === 1 ? "1 try" : `${count} tries`),
    duration: (days: number) => (days === 1 ? "1 day" : `${days} days`),
    tiles: { closed: "Tickets closed", tries: "Total tries", questions: "Questions to Kai" },
    workOnNext: "Work on next",
    // Prefix of the note of Noor (`work_on_next`) and of the screen text when a next sprint exists; `{note}` has its first letter lowercase.
    nextSprintPrefix: NEXT_SPRINT_PREFIX,
    nextSprint: (note: string) => `${NEXT_SPRINT_PREFIX}${note}`,
    // Replies of the team (ТЗ дашборд, "Реплики команды и вывод ретро", RL-13b). No AI: the variant is chosen from the sprint data at display time.
    remarks: {
      ana: {
        blocked: (ticket: string) => `${ticket} got blocked. The checks are there to catch that early: read the block reason before you push again.`,
        fixed: (ticket: string) => `I left notes on ${ticket} and you fixed them. That's how review is meant to work.`,
        clean: "Every pull request this sprint passed my first review without notes.",
        none: "I didn't review anything this sprint. The tests did the job, and they're green.",
      },
      kai: {
        many: (ticket: string, n: number) => `${ticket} took ${n} red runs. Run the tests locally first; it's faster than waiting for CI.`,
        some: (n: number) => `${n} red runs this sprint, and every one ended green. That's normal.`,
        one: "1 red run this sprint, and it ended green. That's normal.",
        none: "Not a single red run this sprint. Keep running the tests before you push.",
      },
      noor: {
        1: (days: string) => `In ${days}, you gave clients the real service list, free times and booking with no double bookings. That's the core a salon needs.`,
        2: (days: string) => `In ${days}, clients got to see, cancel and move their bookings without calling the salon. Fewer calls, fewer no-shows.`,
      },
    },
    questions: {
      useful: "What was useful?",
      stuck: "Where did you get stuck?",
      ai: "How much of your code did the AI assistant write?",
      learned: "What did you learn?",
    },
    aiShare: ["0–25%", "25–50%", "50–75%", "75–100%"],
    skip: "Skip",
    send: "Send",
    startSprint2: "Start Sprint 2",
    thanks: "Thanks — this goes straight to the people building ReactantLab.",
    error: "Something went wrong. Try again in a minute.",
  },
  project: {
    tabs: [
      { value: "product-brief", label: "Product brief" },
      { value: "screens", label: "Screens" },
      { value: "api", label: "API" },
      { value: "data-model", label: "Data model" },
      { value: "conventions", label: "Conventions" },
    ],
    openInRepo: "Open in repository",
  },
  settings: {
    account: "Account",
    repository: "Repository",
    deleteAccount: "Delete account",
    githubLogin: "GitHub login",
    email: "Email",
    startOver: "Start this ticket over",
    startOverNone: "You can start a ticket over once you're working on one.",
    deleteExplainer: "This deletes your profile, team memory and history. Your repository is archived.",
    deleteKeepCode:
      "Your repository stays public as a read-only archive, including your commits and review comments. To keep your code, fork it first.",
    deleteRevoke: "You can also revoke ReactantLab's access in your GitHub settings.",
    deleteConfirm: "Type your GitHub login to confirm.",
    deleteCancel: "Cancel",
    deleteMismatch: "That doesn't match your GitHub login.",
    deleteError: "Couldn't delete your account. Try again in a minute.",
  },
  deleting: {
    still: "We're still deleting your account. This can take a few minutes.",
    tryAgain: "Try again",
    signOut: "Sign out",
  },
  login: {
    deleted: "Your account was deleted.",
  },
} as const
