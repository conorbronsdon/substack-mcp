import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// The unscoped `substack-mcp` name on npm is a different project, so user-facing
// text must run this package as `npx @conorbronsdon/substack-mcp`.
// Runner, then any dash tokens (flags and `--`), then the unscoped name, bare or as a `--package=`/`-p=` value.
const unscoped = /\b(?:npx|npm (?:exec|x)|pnpm dlx|yarn dlx|bunx)(?:\s+(?!(?:--package|-p)=(?:@conorbronsdon\/)?substack-mcp)-\S*)*\s+(?:(?:--package|-p)=)?substack-mcp(?![\w.])/;

const root = fileURLToPath(new URL("../../", import.meta.url));
const read = (path: string) => readFileSync(`${root}/${path}`, "utf8");
const listFiles = (dir: string): string[] =>
  readdirSync(`${root}/${dir}`, { recursive: true, encoding: "utf8" })
    .map((path) => `${dir}/${path.replace(/\\/g, "/")}`)
    .filter((path) => /\.(?:md|ts|mjs|json|toml|ya?ml)$/.test(path) && !path.includes("/__tests__/"));

// CHANGELOG.md is left out: its past entries describe the old command.
const files = ["README.md", "PRIVACY.md", "SECURITY.md", "CONTRIBUTING.md", ...["docs", "skills", "examples", "src"].flatMap(listFiles)];

describe("npx commands in user-facing text", () => {
  it("matches only the unscoped package name", () => {
    for (const text of [
      "npx substack-mcp login", "npx -y substack-mcp", "npx --yes substack-mcp@latest", "npm exec substack-mcp",
      "npm exec -- substack-mcp login", "npm x -- substack-mcp", "npx --package substack-mcp -- substack-mcp login",
      "npx --package=playwright --package=substack-mcp -- substack-mcp login",
      "npx substack-mcp-login", "npx -p substack-mcp substack-mcp-login", "npx --package=substack-mcp -- substack-mcp login", "`npx substack-mcp`",
    ]) expect(text).toMatch(unscoped);
    for (const text of [
      "npx @conorbronsdon/substack-mcp login", "npx -y @conorbronsdon/substack-mcp", "npx --package=@conorbronsdon/substack-mcp substack-mcp login",
      "npm exec -- @conorbronsdon/substack-mcp login", "npx -p @conorbronsdon/substack-mcp substack-mcp-login",
      "npx --package=playwright --package=@conorbronsdon/substack-mcp -- substack-mcp login",
      "npx playwright install chromium", "substack-mcp login", "npm install @conorbronsdon/substack-mcp playwright",
    ]) expect(text).not.toMatch(unscoped);
  });

  it("uses the scoped name everywhere except the two warnings about it", () => {
    expect(files).toEqual(expect.arrayContaining(["docs/operator-cli.md", "docs/subscriber-step-up.md", "src/login.ts"]));
    const hits = files.flatMap((path) =>
      read(path).split(/\r?\n/).filter((line) => unscoped.test(line)).map((line) => `${path}: ${line}`));
    expect(hits.sort()).toEqual([
      "docs/operator-cli.md: `npx substack-mcp` downloads and runs it when this package is not installed in",
      "docs/subscriber-step-up.md: Do not use the unscoped `npx substack-mcp`: that npm name belongs to a different project.",
    ]);
  });

  it("names a bin that npx resolves from the scoped package", () => {
    // With several bins, npx runs the one named after the package without its scope.
    const pkg = JSON.parse(read("package.json"));
    expect(pkg.name).toBe("@conorbronsdon/substack-mcp");
    expect(pkg.bin["substack-mcp"]).toBe("./dist/index.js");
  });
});
