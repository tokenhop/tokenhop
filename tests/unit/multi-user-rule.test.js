// YAN-909: one multi-user cardinality rule shared by the UI gate, the settings
// split and the gateway keyless check.
import { describe, expect, it } from "vitest";
import { countActiveUsersSync, isMultiUserCount } from "@/lib/users/multiUserRule.js";

describe("multi-user rule", () => {
  it("is multi-user from 2 active users", () => {
    expect([0, 1, 2, 3].map(isMultiUserCount)).toEqual([false, false, true, true]);
  });

  it("counts only active users, 0 when the query returns nothing", () => {
    const calls = [];
    const db = {
      get: (sql) => {
        calls.push(sql);
        return { n: 2 };
      },
    };
    expect(countActiveUsersSync(db)).toBe(2);
    expect(calls[0]).toMatch(/status = 'active'/);
    expect(countActiveUsersSync({ get: () => undefined })).toBe(0);
  });
});
