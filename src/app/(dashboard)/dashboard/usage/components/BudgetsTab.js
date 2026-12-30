"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  Button,
  Card,
  ConfirmDialog,
  EmptyState,
  ErrorState,
  LoadingState,
  Meter,
  Select,
  StatusPill,
} from "@/shared/components";
import { SCOPE_LABELS, WINDOW_LABELS } from "../lib/budgetLabels";
import { budgetLimitRows, budgetResetAt, money, pctLeft, pctUsed } from "../lib/budgetMeter";
import { removeBudget } from "../lib/removeBudget";
import BudgetDialog from "./BudgetDialog";
import BudgetMarker from "./BudgetMarker";

// Budgets tab (YAN-376): list over GET /api/workspaces/:id/budgets.
// Rows carry spent{usd,tokens,requests,notionalUsd} for the current window.
// Meter value is percentage LEFT so the shared level colors stay meaningful
// (≤20% left = err). Notional USD is an estimate, never billing. Create/edit
// uses BudgetDialog; `canManage` gates create and edit, `canRemove` gates
// Remove (YAN-3925; deleting is a raise). The server enforces both.
// YAN-1830: rows also carry notices{soft,hard} — the notices sent in the
// current window — shown as pills, so they survive reloads without the stream.
// `refreshKey` (bumped by the page when a live notice arrives) refetches them.
// Switch off (YAN-1829): `workspaceId` is the "default" alias and
// `scopeTypes` is [workspace, key]; the key picker reads the off-mode
// budget-keys route (YAN-1912) when the page passes `offKeys`.

function LimitRow({ label, spent, limit, format }) {
  const left = pctLeft(spent, limit);
  const used = pctUsed(spent, limit);
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <div className="flex items-baseline justify-between gap-2 text-sm">
        <span className="text-muted">{label}</span>
        <span className="font-mono text-text">
          {format(spent)} / {format(limit)}
          <span className="ms-1 text-xs text-subtle">{used}% used</span>
        </span>
      </div>
      <Meter
        value={left ?? 0}
        label={`${label} budget used`}
        valueText={`${format(spent)} of ${format(limit)} used, ${Math.round(left ?? 0)}% left`}
      />
    </div>
  );
}

export function BudgetRow({ budget, onEdit, onRemove }) {
  const { spent = {}, scopeType, scopeId, window: win, softLimitPct } = budget;
  const resetAt = budgetResetAt(budget);
  const limits = budgetLimitRows(budget);
  return (
    <li className="flex min-w-0 flex-col gap-4 rounded-xl bg-raised p-4">
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <span className="text-sm font-semibold text-text">
          {SCOPE_LABELS[scopeType] || scopeType}
        </span>
        {scopeType !== "workspace" && scopeType !== "user" && scopeId && (
          <code className="truncate rounded-md bg-panel px-1.5 py-0.5 font-mono text-xs text-muted">
            {scopeId}
          </code>
        )}
        <StatusPill variant="info" size="sm">
          {WINDOW_LABELS[win] || win}
        </StatusPill>
        {softLimitPct != null && (
          <StatusPill variant="warn" size="sm">
            Soft at {softLimitPct}%
          </StatusPill>
        )}
        <BudgetMarker budget={budget} limits={limits} />
        {onEdit && (
          <Button variant="ghost" size="sm" onClick={() => onEdit(budget)}>
            Edit
          </Button>
        )}
        {onRemove && (
          <Button variant="ghost" size="sm" onClick={() => onRemove(budget)}>
            Remove
          </Button>
        )}
        {resetAt && (
          <span className="ms-auto text-xs text-subtle">
            Resets {new Date(resetAt).toLocaleString()}
          </span>
        )}
      </div>
      {limits.length > 0 ? (
        <div className="flex min-w-0 flex-col gap-3">
          {limits.map((row) => (
            <LimitRow key={row.label} {...row} />
          ))}
        </div>
      ) : (
        <p className="text-sm text-muted">No limits set — tracking spend only.</p>
      )}
      <p className="text-xs text-subtle">
        Notional spend {money(spent.notionalUsd)} — estimate, not billing.
      </p>
    </li>
  );
}

export default function BudgetsTab({
  workspaceId,
  canManage = false,
  canRemove = false,
  canManageUsers = false,
  scopeTypes,
  offKeys = false,
  refreshKey = 0,
}) {
  const [state, setState] = useState({ budgets: null, error: null, loading: true });
  const workspaceOnly = Array.isArray(scopeTypes) && !scopeTypes.includes("membership");
  const [reload, setReload] = useState(0);
  const retry = useCallback(() => setReload((value) => value + 1), []);
  const [dialog, setDialog] = useState(null); // null | { budget: object|null }
  const [removing, setRemoving] = useState(null); // null | budget
  // A removed row takes its opener button with it: focus the list region then.
  // Null on Cancel, so focus returns to the Remove button.
  const regionRef = useRef(null);
  const returnFocusRef = useRef(null);
  const askRemove = (budget) => {
    returnFocusRef.current = null;
    setRemoving(budget);
  };
  // Admin/owner only (server enforces): "User" target picks one account via
  // GET /api/users ({users:[{id,displayName,username,email}]}); budgets then
  // read from GET /api/users/:id/budgets. Hidden when OFF (404 → error state).
  const [target, setTarget] = useState("workspace");
  const [userId, setUserId] = useState("");
  const [users, setUsers] = useState([]);
  const userTarget = canManageUsers && target === "user";
  const canEdit = userTarget ? canManageUsers && Boolean(userId) : canManage;

  useEffect(() => {
    if (!canManageUsers) return undefined;
    const controller = new AbortController();
    fetch("/api/users?pageSize=100", { signal: controller.signal })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`users ${r.status}`))))
      .then(
        (data) =>
          !controller.signal.aborted && setUsers(Array.isArray(data.users) ? data.users : []),
      )
      .catch(() => {
        if (!controller.signal.aborted) setUsers([]);
      });
    return () => controller.abort();
  }, [canManageUsers]);

  const listUrl =
    userTarget && userId
      ? `/api/users/${encodeURIComponent(userId)}/budgets`
      : `/api/workspaces/${encodeURIComponent(workspaceId)}/budgets`;

  const confirmRemove = async () => {
    await removeBudget(listUrl, removing.id);
    returnFocusRef.current = regionRef.current;
    setRemoving(null);
    retry();
  };

  // One effect owns the list, so a newer request always aborts the older one.
  // A URL change or `reload` shows the loading state; a `refreshKey` bump (a
  // live budget notice, YAN-1830) refreshes in the background and keeps the
  // current rows on screen. `shown` is the URL+reload the rows belong to.
  const shown = useRef(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `reload` re-fetches after a save; `refreshKey` after a live notice
  useEffect(() => {
    if (!workspaceId) return undefined;
    if (userTarget && !userId) {
      shown.current = null;
      setState({ budgets: [], error: null, loading: false });
      return undefined;
    }
    const view = `${listUrl}#${reload}`;
    const background = shown.current === view;
    shown.current = view;
    const controller = new AbortController();
    if (!background) setState({ budgets: null, error: null, loading: true });
    fetch(listUrl, {
      signal: controller.signal,
    })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`budgets ${r.status}`))))
      .then((data) => {
        if (controller.signal.aborted) return;
        setState({
          budgets: Array.isArray(data.budgets) ? data.budgets : [],
          error: null,
          loading: false,
        });
      })
      .catch((error) => {
        if (controller.signal.aborted) return;
        // A failed background refresh keeps rows already on screen.
        setState((s) => (background && s.budgets ? s : { budgets: null, error, loading: false }));
      });
    return () => controller.abort();
  }, [workspaceId, userTarget, userId, listUrl, reload, refreshKey]);

  return (
    <Card
      title="Budgets"
      subtitle={
        userTarget
          ? "Spend limits for one account. Meters show what's left in the current window."
          : "Spend limits for this workspace. Meters show what's left in the current window."
      }
      action={
        canEdit ? (
          <Button
            variant="secondary"
            size="sm"
            icon="add"
            // Until the list resolves the off-mode key workspace is unknown.
            disabled={state.budgets === null}
            onClick={() => setDialog({ budget: null })}
          >
            Add budget
          </Button>
        ) : null
      }
    >
      {canManageUsers && (
        <div className="mb-4 grid gap-3 sm:grid-cols-2">
          <Select
            label="Budgets for"
            placeholder={null}
            value={target}
            onChange={(e) => {
              setTarget(e.target.value);
              setUserId("");
            }}
            options={[
              { value: "workspace", label: "Workspace" },
              { value: "user", label: "User" },
            ]}
          />
          {target === "user" && (
            <Select
              label="User"
              placeholder={null}
              value={userId}
              onChange={(e) => setUserId(e.target.value)}
              options={[
                { value: "", label: users.length ? "Select a user" : "No users found" },
                ...users.map((u) => ({
                  value: u.id,
                  label: u.displayName || u.username || u.email || u.id,
                })),
              ]}
            />
          )}
        </div>
      )}
      <div ref={regionRef} tabIndex={-1}>
        {state.loading ? (
          <LoadingState label="Loading budgets" />
        ) : state.error ? (
          <ErrorState
            title="Couldn't load budgets"
            message={state.error.message || "Try reloading the page."}
            onRetry={retry}
          />
        ) : state.budgets.length === 0 ? (
          <EmptyState
            icon="savings"
            title={userTarget && !userId ? "Pick a user" : "No budgets yet"}
            body={
              userTarget
                ? userId
                  ? "Budgets cap cost, tokens or requests per window for this account."
                  : "Choose a user above to see their budgets."
                : workspaceOnly
                  ? "Budgets cap cost, tokens or requests per window for this workspace and its keys."
                  : "Budgets cap cost, tokens or requests per window for this workspace, its keys, members and grants."
            }
          />
        ) : (
          <ul className="flex min-w-0 flex-col gap-3">
            {state.budgets.map((budget) => (
              <BudgetRow
                key={budget.id}
                budget={budget}
                onEdit={canEdit ? (b) => setDialog({ budget: b }) : undefined}
                onRemove={canRemove ? askRemove : undefined}
              />
            ))}
          </ul>
        )}
      </div>
      {dialog && workspaceId && (
        <BudgetDialog
          isOpen
          onClose={() => setDialog(null)}
          workspaceId={workspaceId}
          offKeys={offKeys}
          scopeTypes={scopeTypes}
          userId={userTarget ? userId : undefined}
          budget={dialog.budget}
          onSaved={retry}
        />
      )}
      <ConfirmDialog
        isOpen={Boolean(removing)}
        onClose={() => setRemoving(null)}
        onConfirm={confirmRemove}
        title="Remove this budget?"
        message={
          removing && (
            <>
              <span className="block font-semibold text-text">
                <span>{SCOPE_LABELS[removing.scopeType] || removing.scopeType}</span>
                {" · "}
                <span>{WINDOW_LABELS[removing.window] || removing.window}</span>
                {removing.scopeType !== "workspace" && removing.scopeType !== "user" && (
                  <code className="ms-2 font-mono text-xs">{removing.scopeId}</code>
                )}
              </span>
              <span>Its limits stop applying right away. Usage history is kept.</span>
            </>
          )
        }
        confirmText="Remove budget"
        variant="danger"
        returnFocusRef={returnFocusRef}
      />
    </Card>
  );
}
