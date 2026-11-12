// UI strings, kept out of markup for the future Russian locale.
// Source: ТЗ лендинг, blocks 0-4.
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
    footer:
      "Three tickets make a sprint. The sprint ends with a retro: what you shipped, what slowed you down, and one thing to work on next.",
  },
} as const
