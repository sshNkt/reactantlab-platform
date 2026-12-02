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
    // Slotly code that Kai commits into a student's repository (RL-14): not code of the platform.
    "content/slotly/**",
    ".ui-check/**",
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
]);

export default eslintConfig;
