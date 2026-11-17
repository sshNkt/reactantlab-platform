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
