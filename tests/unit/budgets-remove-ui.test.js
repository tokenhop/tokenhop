// YAN-3925: a budget row offers Remove (with confirm) to whoever the DELETE
// routes allow. Route authorization itself is covered by budgets-routes.
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { removeBudget } from "@/app/(dashboard)/dashboard/usage/lib/removeBudget";
import { createSsr } from "../helpers/renderSsr.js";

const budget = {
  id: "b 1",
  scopeType: "workspace",
  window: "month",
  limitUsd: 5,
  spent: { usd: 1, notionalUsd: 1 },
};

describe("BudgetRow actions", () => {
  let ssr;
  let BudgetRow;
  beforeAll(async () => {
    ssr = await createSsr();
    ({ BudgetRow } = await ssr.load(
      "/src/app/(dashboard)/dashboard/usage/components/BudgetsTab.js",
    ));
  });
  afterAll(async () => {
    await ssr.close();
  });

  const render = (props) => renderToStaticMarkup(createElement(BudgetRow, { budget, ...props }));

  it("shows Remove only when removal is allowed", () => {
    expect(render({ onRemove: () => {} })).toContain("Remove");
    // A manager who may lower limits still gets Edit, not Remove.
    const managerRow = render({ onEdit: () => {} });
    expect(managerRow).toContain("Edit");
    expect(managerRow).not.toContain("Remove");
  });
});

describe("removeBudget", () => {
  const response = (status, body) => ({
    ok: status < 400,
    status,
    json: async () => body,
  });

  it.each(["/api/workspaces/w1/budgets", "/api/users/u1/budgets"])(
    "sends DELETE under %s",
    async (base) => {
      const request = vi.fn().mockResolvedValue(response(200, { budget }));
      await removeBudget(base, budget.id, request);
      expect(request).toHaveBeenCalledWith(`${base}/b%201`, { method: "DELETE" });
    },
  );

  it("treats an already-removed budget as done", async () => {
    const request = vi.fn().mockResolvedValue(response(404, { error: "Budget not found" }));
    await expect(removeBudget("/api/x", "b1", request)).resolves.toBeUndefined();
  });

  it("does not treat the feature-off 404 as removed", async () => {
    const request = vi.fn().mockResolvedValue(response(404, { error: "Not found" }));
    await expect(removeBudget("/api/x", "b1", request)).rejects.toThrow("Not found");
  });

  it("surfaces the route's error", async () => {
    const forbidden = vi.fn().mockResolvedValue(response(403, { error: "Forbidden" }));
    await expect(removeBudget("/api/x", "b1", forbidden)).rejects.toThrow("Forbidden");
    const opaque = vi.fn().mockResolvedValue({
      ok: false,
      status: 500,
      json: async () => {
        throw new Error("not json");
      },
    });
    await expect(removeBudget("/api/x", "b1", opaque)).rejects.toThrow("Request failed (500)");
  });
});

it("gates Remove on the DELETE routes' rule in the Usage page", () => {
  const page = readFileSync(
    new URL("../../src/app/(dashboard)/dashboard/usage/page.js", import.meta.url),
    "utf8",
  );
  // Switch on: deleting is a raise (instance.budgets.raise). Switch off: the
  // tab is only shown to the dashboard admin, who may delete.
  expect(page).toContain('canRemove={view.can("instance.budgets.raise")}');
  expect(page).toMatch(/workspaceId="default"\s+canManage\s+canRemove\s/);
});
