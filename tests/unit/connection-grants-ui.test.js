// YAN-3177: the Share dialog lists a connection's active grants and revokes
// them through the existing GET and DELETE grants routes.
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import {
  listConnectionGrants,
  revokeConnectionGrant,
} from "@/app/(dashboard)/dashboard/providers/grantsApi";
import {
  activeOutgoingGrants,
  grantGranteeLabel,
} from "@/app/(dashboard)/dashboard/providers/sharing";

const response = (body, ok = true) => ({ ok, json: async () => body });

describe("activeOutgoingGrants", () => {
  it("drops revoked and malformed rows", () => {
    const grants = [
      { id: "g1", revokedAt: null },
      { id: "g2", revokedAt: "2026-12-01T00:00:00.000Z" },
      { revokedAt: null },
      null,
      { id: "g3" },
    ];
    expect(activeOutgoingGrants(grants).map((g) => g.id)).toEqual(["g1", "g3"]);
    expect(activeOutgoingGrants(undefined)).toEqual([]);
  });
});

describe("grantGranteeLabel", () => {
  const workspaces = [{ id: "ws-team", name: "Team" }];
  const members = [{ userId: "u2", displayName: "Sam" }];

  it("names workspaces and members when known, else shows the id", () => {
    expect(grantGranteeLabel({ workspaceId: "ws-team" }, { workspaces })).toBe("Workspace: Team");
    expect(grantGranteeLabel({ workspaceId: "ws-x" }, { workspaces })).toBe("Workspace: ws-x");
    expect(grantGranteeLabel({ userId: "u2" }, { members })).toBe("Member: Sam");
    expect(grantGranteeLabel({ userId: "u9" }, { members })).toBe("Member: u9");
    expect(grantGranteeLabel({}, {})).toBe("Unknown grantee");
  });
});

describe("grantsApi", () => {
  it("lists only active grants from GET /api/providers/[id]/grants", async () => {
    const request = vi.fn().mockResolvedValue(
      response({
        grants: [
          { id: "g1", workspaceId: "ws-team", revokedAt: null },
          { id: "g2", userId: "u2", revokedAt: "2026-12-01T00:00:00.000Z" },
        ],
      }),
    );
    const grants = await listConnectionGrants("conn/1", request);
    expect(request).toHaveBeenCalledWith("/api/providers/conn%2F1/grants", { cache: "no-store" });
    expect(grants.map((g) => g.id)).toEqual(["g1"]);
  });

  it("surfaces the route's error on a failed list", async () => {
    const forbidden = vi.fn().mockResolvedValue(response({ error: "Forbidden" }, false));
    await expect(listConnectionGrants("c1", forbidden)).rejects.toThrow("Forbidden");
    const opaque = vi.fn().mockResolvedValue({
      ok: false,
      json: async () => {
        throw new Error("not json");
      },
    });
    await expect(listConnectionGrants("c1", opaque)).rejects.toThrow(
      "Could not load who has access.",
    );
  });

  it("revokes through DELETE /api/providers/[id]/grants/[grantId]", async () => {
    const request = vi
      .fn()
      .mockResolvedValue(response({ grant: { id: "g1", revokedAt: "2026-12-08T00:00:00.000Z" } }));
    const grant = await revokeConnectionGrant("c1", "g 1", request);
    expect(request).toHaveBeenCalledWith("/api/providers/c1/grants/g%201", { method: "DELETE" });
    expect(grant.id).toBe("g1");
    const missing = vi.fn().mockResolvedValue(response({ error: "Grant not found" }, false));
    await expect(revokeConnectionGrant("c1", "g1", missing)).rejects.toThrow("Grant not found");
  });
});

it("wires the list and revoke calls into the Share dialog", () => {
  const text = readFileSync(
    new URL(
      "../../src/app/(dashboard)/dashboard/providers/components/ShareDialog.js",
      import.meta.url,
    ),
    "utf8",
  );
  expect(text).toContain("listConnectionGrants(id)");
  expect(text).toContain("revokeConnectionGrant(connection.id, grant.id)");
  expect(text).toContain('aria-label="Shared with"');
  // A list response sent before a revoke never replaces the list.
  expect(text).toContain("seq !== grantsSeq.current");
  expect(text).toMatch(/if \(revokingId\) return;\s+grantsSeq\.current \+= 1;/);
  expect(text).toMatch(
    /prev\.filter\(\(g\) => g\.id !== grant\.id\)\);[\s\S]{0,200}loadGrants\(connection\.id\);/,
  );
  // No budget retry or "keep share" while a revoke is in flight.
  expect(text).toMatch(/const submitDisabled =\s+submitting \|\|\s+Boolean\(revokingId\)/);
  expect(text).toContain("disabled={submitting || Boolean(revokingId)}");
  // Revoking the just-created grant clears the partial-share (budget) state.
  expect(text).toMatch(
    /grant\.id === createdGrantId\) \{\s+setCreatedGrantId\(null\);\s+setGrantDone\(false\);/,
  );
});
