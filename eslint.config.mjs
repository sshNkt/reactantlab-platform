import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
  ]),
  // Generated React Bits components, kept verbatim: they write a ref during render.
  {
    files: ["components/FaultyTerminal.tsx", "components/MagicBento.tsx"],
    rules: { "react-hooks/refs": "off" },
  },
  // MagicBento: our usage passes no image, so the <img> tag is never rendered.
  {
    files: ["components/MagicBento.tsx"],
    rules: { "@next/next/no-img-element": "off" },
  },
  // PixelCard: generated, logic kept verbatim; it writes a ref during render.
  {
    files: ["components/PixelCard.tsx"],
    rules: { "react-hooks/refs": "off" },
  },
]);

export default eslintConfig;
