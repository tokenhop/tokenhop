"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { Button, Callout, ConfirmDialog } from "@/shared/components";
import { groupRetiredConnections } from "open-sse/config/retiredProviders.js";

/**
 * YAN-3215: saved connections of a removed provider (Cursor IDE) stay in
 * storage but are never routed. Show a notice that names the replacement and
 * lets the user delete them; nothing is deleted automatically.
 */
export default function RetiredConnectionsNotice({ connections, onDeleted }) {
  const groups = useMemo(() => groupRetiredConnections(connections), [connections]);
  const [confirming, setConfirming] = useState(null);
  if (groups.length === 0) return null;

  const deleteGroup = async (group) => {
    const results = await Promise.allSettled(
      group.connections.map((c) =>
        fetch(`/api/providers/${encodeURIComponent(c.id)}`, { method: "DELETE" }),
      ),
    );
    onDeleted?.();
    const failed = results.filter((r) => r.status === "rejected" || !r.value.ok).length;
    if (failed > 0) throw new Error(`${failed} connection(s) could not be deleted. Try again.`);
    setConfirming(null);
  };

  return (
    <>
      {groups.map((group) => {
        const count = group.connections.length;
        return (
          <Callout key={group.id} variant="warn" title={`${group.name} is no longer supported`}>
            <p className="text-sm">{group.message}</p>
            <p className="mt-1 text-sm">
              {count === 1
                ? `1 saved ${group.name} connection is not used for requests.`
                : `${count} saved ${group.name} connections are not used for requests.`}
            </p>
            <span className="mt-3 flex flex-wrap items-center gap-2">
              <Link
                href={`/dashboard/providers/${group.replacement}`}
                className="text-sm font-semibold underline"
              >
                Set up Grok CLI
              </Link>
              <Button size="sm" variant="secondary" onClick={() => setConfirming(group)}>
                {count === 1 ? "Delete saved connection" : `Delete ${count} saved connections`}
              </Button>
            </span>
          </Callout>
        );
      })}
      <ConfirmDialog
        isOpen={Boolean(confirming)}
        onClose={() => setConfirming(null)}
        onConfirm={() => deleteGroup(confirming)}
        title={confirming ? `Delete saved ${confirming.name} connections?` : "Delete"}
        message="This removes the stored credentials for these connections. It can't be undone."
        confirmText="Delete"
        variant="danger"
      />
    </>
  );
}
