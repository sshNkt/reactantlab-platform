import type { NextConfig } from "next";

// ANALYZE=true next build --webpack  (the analyzer plugin is webpack-only;
// for Turbopack use `npx next analyze`).
// Loaded only for analysis, so a normal build does not need the devDependency.
const withBundleAnalyzer =
  process.env.ANALYZE === "true"
    ? // eslint-disable-next-line @typescript-eslint/no-require-imports
      (require("@next/bundle-analyzer") as typeof import("@next/bundle-analyzer"))({ enabled: true })
    : (config: NextConfig) => config;

const nextConfig: NextConfig = {
  // Kai's files (RL-14) and the Project docs (RL-15, content/slotly/docs) are read from disk at run time: put them into the server bundles that open his PR (webhook, cron, dashboard screens).
  // https://nextjs.org/docs/app/api-reference/config/next-config-js/output#caveats
  outputFileTracingIncludes: {
    "/api/github/webhook": ["./content/slotly/kai-cancel-booking/**/*"],
    "/api/cron/reconcile": ["./content/slotly/kai-cancel-booking/**/*"],
    "/app/**": ["./content/slotly/kai-cancel-booking/**/*", "./content/slotly/docs/**/*"],
  },
  cacheComponents: true,
  partialPrefetching: true,
  images: {
    remotePatterns: [{ protocol: "https", hostname: "avatars.githubusercontent.com" }],
  },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default withBundleAnalyzer(nextConfig);
