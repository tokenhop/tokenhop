import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

// Regression guard for YAN-388: status fetch effects that depended on the
// onStatusUpdate identity re-ran after every parent re-render, looping
// /api/cli-tools/*-settings requests. The harness has no DOM renderer, so this
// pins the dependency lists of the exact hooks that looped.
// ponytail: source-level check; swap for a component test if a DOM env lands.

const root = resolve(import.meta.dirname, "../../src/app/(dashboard)/dashboard/cli-tools");
const read = (file) => readFileSync(resolve(root, file), "utf8");

/** Dependency list of the first hook closing (`}, [deps]);`) after `marker`. */
function depsAfter(source, marker) {
  const start = source.indexOf(marker);
  if (start === -1) throw new Error(`marker not found: ${marker}`);
  const match = /\n {2}\}, \[([^\]]*)\]\);/.exec(source.slice(start));
  if (!match) throw new Error(`no hook deps after: ${marker}`);
  return match[1]
    .split(",")
    .map((dep) => dep.trim())
    .filter(Boolean);
}

describe("CLI tool status fetch stability", () => {
  it("page passes a stable status callback", () => {
    const page = read("CLIToolsPageClient.js");
    expect(page).toMatch(/const handleStatusUpdate = useCallback\([\s\S]*?\n {4}\[\],\n {2}\);/);
    expect(page).toMatch(/onStatusUpdate=\{handleStatusUpdate\}/);
    expect(page).not.toMatch(/onStatusUpdate=\{\(/);
  });

  it("useSetupCard status effect depends only on real inputs", () => {
    const shared = read("components/setupCard.js");
    expect(depsAfter(shared, "fetch(statusUrl)\n        .then")).toEqual([
      "statusUrl",
      "aliasesUrl",
      "workspaceId",
      "toolId",
      "ready",
      "canHostOps",
    ]);
  });

  it("the shared status fetcher reads the latest callback from a ref", () => {
    const source = read("components/setupCard.js");
    expect(source).toMatch(/const onStatusUpdateRef = useRef\(onStatusUpdate\)/);
    expect(source).not.toMatch(/[^.]onStatusUpdate\?\.\(/);
  });

  it("no card fetches status or reports it to the page on its own", () => {
    const cards = readdirSync(resolve(root, "components")).filter(
      (f) => f.endsWith("ToolCard.js") && !f.startsWith("Mitm"),
    );
    expect(cards.length).toBeGreaterThan(13);
    for (const file of cards) {
      const source = read(`components/${file}`);
      expect(source, file).not.toContain("onStatusUpdate");
      // A fetch with no init is a GET; cards may only send writes.
      expect(source, file).not.toMatch(/fetch\((ENDPOINT|"\/api\/cli-tools\/[^"]*")\)/);
    }
  });
});

// Merge-gate regression: a card that rebuilt its own payload
// (`{ installed: true, hasTokenhop }`) dropped `status.error`, so the panel
// said "Not configured" while the grid said "Detection failed".
describe("setup panels pass the real detection payload", () => {
  const cards = readdirSync(resolve(root, "components")).filter((f) => f.endsWith("ToolCard.js"));

  it("no card synthesizes an installed payload for deriveToolStatus", () => {
    for (const file of cards) {
      const source = read(`components/${file}`);
      expect(source, file).not.toMatch(/deriveToolStatus\(\s*tool,\s*\{/);
      expect(source, file).not.toMatch(/installed:\s*true/);
    }
  });

  it("CopilotToolCard derives its pill from the fetched status", () => {
    const source = read("components/CopilotToolCard.js");
    expect(source).toMatch(/status=\{status \? deriveToolStatus\(tool, status\) : null\}/);
  });
});

describe("remote CLI tools stay on the page", () => {
  it("keeps the grid under one local-only notice", () => {
    const page = read("CLIToolsPageClient.js");
    expect(page).not.toMatch(/if \(localOnly\) return <LocalOnlyNotice/);
    expect(page).toMatch(/\{localOnly && <LocalOnlyNotice manualBelow \/>\}/);
    expect(page).toMatch(/remote=\{localOnly\}/);
  });

  it("keeps the tool detail panel under the notice", () => {
    const detail = read("[toolId]/ToolDetailClient.js");
    expect(detail).toMatch(/\{localOnly && <LocalOnlyNotice manualBelow \/>\}/);
    expect(detail).toMatch(/<ToolSetupPanel/);
    expect(detail).not.toMatch(/localOnly \? \(/);
  });
});
