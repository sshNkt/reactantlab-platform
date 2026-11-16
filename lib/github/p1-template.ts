// Content of the P1 check template repository (minimal, dependency-free).
export const TEMPLATE_FILES: Record<string, string> = {
  "README.md": `Push rejected? Accept the invite.

# P1 check repository

Minimal template used to verify the GitHub cycle: a test, a \`grade\` workflow, protected \`main\`.
`,
  "package.json": `{
  "name": "p1-check",
  "version": "1.0.0",
  "private": true,
  "scripts": { "test": "node --test" }
}
`,
  "sum.js": `module.exports = function sum(a, b) {
  return a + b;
};
`,
  "sum.test.js": `const { test } = require("node:test");
const assert = require("node:assert");
const sum = require("./sum");

test("sum adds two numbers", () => {
  assert.strictEqual(sum(2, 3), 5);
});
`,
};

export const GRADE_WORKFLOW = `name: grade
on:
  pull_request:
  push:
permissions:
  contents: read
jobs:
  grade:
    runs-on: ubuntu-latest
    timeout-minutes: 5
    steps:
      - uses: actions/checkout@v4
      - run: node --test
`;
