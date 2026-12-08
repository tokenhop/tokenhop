"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button, Callout, Checkbox, Input, Modal, Select } from "@/shared/components";
import { createBudget } from "@/shared/utils/createBudget.js";
import { useNotificationStore } from "@/store/notificationStore";
import { listConnectionGrants, revokeConnectionGrant } from "../grantsApi";
import {
  buildSharePayload,
  grantGranteeLabel,
  isPersonalConnection,
  memberGranteeOptions,
  shareableWorkspaceOptions,
} from "../sharing";

const TERMS_LINKS = [
  { href: "https://www.anthropic.com/legal/consumer-terms", label: "Anthropic consumer terms" },
  {
    href: "https://code.claude.com/docs/en/legal-and-compliance",
    label: "Claude Code legal and compliance",
  },
  { href: "https://openai.com/policies/terms-of-use/", label: "OpenAI terms of use" },
  {
    href: "https://help.openai.com/en/articles/11369540-using-codex-with-your-chatgpt-plan",
    label: "Codex subscription terms",
  },
  {
    href: "https://docs.github.com/en/site-policy/github-terms/github-terms-of-service",
    label: "GitHub terms of service",
  },
];

/** Read one JSON body without throwing (empty/HTML error bodies → null). */
const readJson = (res) => res.json().catch(() => null);

/**
 * Share a connection (YAN-376): grant a workspace or a single member access
 * to one connection, optionally narrowed by model list and rpm/tpm. Personal
 * (subscription-bound) connections additionally need the instance
 * allowPersonalConnectionGrants toggle (owner/admin only) and an explicit
 * acknowledgement before the terms echo is ever sent. Payload assembly is
 * {@link buildSharePayload}; the checkbox gates the POST, never an auto-ack.
 */
export default function ShareDialog({
  isOpen,
  onClose,
  connection,
  workspaces,
  userId,
  isInstanceAdmin = false,
  onShared,
}) {
  const notify = useNotificationStore();
  const personal = isPersonalConnection(connection);

  const [granteeType, setGranteeType] = useState("workspace");
  const [workspaceId, setWorkspaceId] = useState("");
  const [granteeUserId, setGranteeUserId] = useState("");
  const [members, setMembers] = useState([]);
  const [membersError, setMembersError] = useState("");
  const [modelsText, setModelsText] = useState("");
  const [rpm, setRpm] = useState("");
  const [tpm, setTpm] = useState("");
  const [budgetUsd, setBudgetUsd] = useState("");
  const [budgetWindow, setBudgetWindow] = useState("month");
  // Created grant id, set once the grant POST succeeds. While set, Submit
  // retries ONLY the budget POST — the grant is already active server-side
  // and must never be re-created.
  const [createdGrantId, setCreatedGrantId] = useState(null);
  // Grant POST already sent but returned no id with a budget pending: the
  // grant likely exists server-side, so fail closed — never re-POST.
  const [grantDone, setGrantDone] = useState(false);
  const [acknowledged, setAcknowledged] = useState(false);
  const [policyAllowed, setPolicyAllowed] = useState(null);
  const [submitting, setSubmitting] = useState(false);
  const [errors, setErrors] = useState([]);
  // YAN-3177: who already has access, with a Revoke action per grant.
  const [grants, setGrants] = useState([]);
  const [grantsError, setGrantsError] = useState("");
  const [grantsLoading, setGrantsLoading] = useState(false);
  const [revokingId, setRevokingId] = useState(null);
  // Bumped by every list request and every revoke: only the latest request's
  // response may replace the list, so a GET sent before a revoke can never
  // bring the revoked row back.
  const grantsSeq = useRef(0);

  const directoryOptions = useMemo(() => shareableWorkspaceOptions(workspaces), [workspaces]);
  const workspaceOptions = useMemo(
    () =>
      directoryOptions.filter((w) => granteeType === "user" || w.value !== connection?.workspaceId),
    [directoryOptions, granteeType, connection?.workspaceId],
  );

  // Reset the form whenever the dialog (re)opens for a target connection.
  // biome-ignore lint/correctness/useExhaustiveDependencies: reset must only run when the modal opens or the target connection changes
  useEffect(() => {
    if (!isOpen) return;
    setGranteeType("workspace");
    setWorkspaceId("");
    setGranteeUserId("");
    setMembers([]);
    setMembersError("");
    setModelsText("");
    setRpm("");
    setTpm("");
    setBudgetUsd("");
    setBudgetWindow("month");
    setCreatedGrantId(null);
    setGrantDone(false);
    setAcknowledged(false);
    setPolicyAllowed(null);
    setSubmitting(false);
    setErrors([]);
  }, [isOpen, connection?.id]);

  // Default the workspace to the first managed shared workspace.
  useEffect(() => {
    if (
      isOpen &&
      !workspaceOptions.some((w) => w.value === workspaceId) &&
      workspaceOptions.length > 0
    ) {
      setWorkspaceId(workspaceOptions[0].value);
    }
  }, [isOpen, workspaceId, workspaceOptions]);

  const connectionId = isOpen ? (connection?.id ?? null) : null;
  const loadGrants = useCallback(async (id, isCancelled = () => false) => {
    const seq = ++grantsSeq.current;
    const stale = () => isCancelled() || seq !== grantsSeq.current;
    setGrantsLoading(true);
    setGrantsError("");
    try {
      const list = await listConnectionGrants(id);
      if (!stale()) setGrants(list);
    } catch (err) {
      if (!stale()) {
        setGrants([]);
        setGrantsError(err?.message || "Could not load who has access.");
      }
    } finally {
      if (!stale()) setGrantsLoading(false);
    }
  }, []);

  useEffect(() => {
    setGrants([]);
    setGrantsError("");
    setRevokingId(null);
    if (!connectionId) return;
    let cancelled = false;
    loadGrants(connectionId, () => cancelled);
    return () => {
      cancelled = true;
    };
  }, [connectionId, loadGrants]);

  const revoke = async (grant) => {
    if (revokingId) return;
    grantsSeq.current += 1; // drop any list response sent before this revoke
    setGrantsLoading(false);
    setRevokingId(grant.id);
    setGrantsError("");
    try {
      await revokeConnectionGrant(connection.id, grant.id);
      setGrants((prev) => prev.filter((g) => g.id !== grant.id));
      // Re-read after the DELETE: it replaces any refresh this revoke
      // invalidated (for example the post-share one), so a new grant shows.
      loadGrants(connection.id);
      // Revoking the grant this dialog just created (budget step pending):
      // leave the partial-share state, so Retry budget never targets a
      // revoked grant and the form can share again.
      if (grant.id === createdGrantId) {
        setCreatedGrantId(null);
        setGrantDone(false);
        setErrors([]);
      }
      notify.success("Stopped sharing");
      onShared?.();
    } catch (err) {
      setGrantsError(err?.message || "Could not stop sharing.");
    } finally {
      setRevokingId(null);
    }
  };

  // Members of the selected shared workspace, only for a user grantee.
  // Personal workspaces never appear in workspaceOptions, so no call is made.
  const membersKey = isOpen && granteeType === "user" ? workspaceId : null;
  useEffect(() => {
    setMembers([]);
    if (!membersKey) return;
    let cancelled = false;
    setMembersError("");
    fetch(`/api/workspaces/${encodeURIComponent(membersKey)}/members`, { cache: "no-store" })
      .then(async (res) => {
        const data = await readJson(res);
        if (cancelled) return; // ignore late fetches
        if (!res.ok) throw new Error(data?.error || "Could not load members");
        setMembers(Array.isArray(data.members) ? data.members : []);
      })
      .catch((err) => {
        if (!cancelled) {
          setMembers([]);
          setMembersError(err?.message || "Could not load members");
        }
      });
    return () => {
      cancelled = true;
    };
  }, [membersKey]);

  // Policy gate: read the instance toggle once per open, owner/admin only.
  // Non-admins never fetch it; they simply cannot share personal connections.
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-check when the target connection changes while open
  useEffect(() => {
    if (!isOpen || !personal || !isInstanceAdmin) return;
    let cancelled = false;
    fetch("/api/settings", { cache: "no-store" })
      .then(async (res) => {
        const data = await readJson(res);
        if (cancelled) return;
        setPolicyAllowed(res.ok ? data?.allowPersonalConnectionGrants === true : false);
      })
      .catch(() => {
        if (!cancelled) setPolicyAllowed(false);
      });
    return () => {
      cancelled = true;
    };
  }, [isOpen, personal, isInstanceAdmin, connection?.id]);

  const userOptions = useMemo(
    () => memberGranteeOptions(members, { excludeUserId: userId }),
    [members, userId],
  );

  const toggleGranteeType = useCallback((next) => {
    setGranteeType(next);
    setGranteeUserId("");
    setErrors([]);
  }, []);

  // Personal connections: admin + toggle + acknowledgement, in that order.
  const personalBlock = personal && (!isInstanceAdmin || policyAllowed !== true || !acknowledged);
  const noWorkspace = directoryOptions.length === 0;
  const shared = Boolean(createdGrantId) || grantDone;
  const wantsBudgetNow = budgetUsd.trim() !== "";
  // A revoke in flight may target the grant a budget retry would use.
  const submitDisabled =
    submitting ||
    Boolean(revokingId) ||
    grantDone ||
    (Boolean(createdGrantId) && !wantsBudgetNow) ||
    workspaceOptions.length === 0 ||
    personalBlock ||
    (granteeType === "user" && !granteeUserId);

  // Non-empty budget field means "also create a budget after the grant".
  const wantsBudget = budgetUsd.trim() !== "";
  const budgetAmount = Number(budgetUsd);
  const budgetError =
    wantsBudget && !(Number.isFinite(budgetAmount) && budgetAmount > 0)
      ? "Enter a dollar amount greater than 0."
      : "";

  const finish = () => {
    notify.success(
      granteeType === "workspace"
        ? "Connection shared with the workspace"
        : "Connection shared with the member",
    );
    onShared?.();
    onClose?.();
  };

  // Passive close (Cancel / overlay / Escape) after the grant POST
  // succeeded: the grant is active server-side, so refresh the parent list
  // without re-POSTing — and without a success toast the user never
  // confirmed (the budget may still be missing).
  const close = () => {
    if (shared) onShared?.();
    onClose?.();
  };

  const submit = async () => {
    setErrors([]);
    if (personalBlock) {
      setErrors(["Acknowledge the provider terms before sharing."]);
      return;
    }
    if (submitDisabled) return;
    if (budgetError) {
      setErrors([budgetError]);
      return;
    }
    setSubmitting(true);
    try {
      // Grant already shared (partial success) → retry only the budget.
      let grantId = createdGrantId;
      if (!grantId) {
        const { payload, errors: buildErrors } = buildSharePayload({
          granteeType,
          workspaceId: granteeType === "workspace" ? workspaceId : null,
          userId: granteeType === "user" ? granteeUserId : null,
          modelsText,
          rpm,
          tpm,
          connection,
        });
        if (!payload) {
          setErrors(buildErrors);
          return;
        }
        const res = await fetch(`/api/providers/${encodeURIComponent(connection.id)}/grants`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
        const data = await readJson(res);
        if (!res.ok) {
          const detail = data?.error || "Could not share this connection.";
          setErrors([data?.warning ? `${detail} ${data.warning}` : detail]);
          return;
        }
        // createGrant row id; budget scope needs it, not the connection id.
        grantId = data?.grant?.id;
        // The dialog may stay open (budget step), so show the new grant.
        loadGrants(connection.id);
        if (wantsBudget && !grantId) {
          setGrantDone(true);
          setErrors(["Connection shared, but budget was not saved. Add it from Usage → Budgets."]);
          return;
        }
      }
      if (wantsBudget) {
        try {
          await createBudget({
            workspaceId: connection.workspaceId,
            scopeType: "grant",
            scopeId: grantId,
            window: budgetWindow,
            limitUsd: budgetUsd,
          });
        } catch (err) {
          // Grant is active; keep the dialog open and let the submit button
          // retry only the budget POST against the stored grant id.
          setCreatedGrantId(grantId);
          setErrors([
            `Connection shared, but budget was not saved: ${err?.message || "try again"}`,
          ]);
          return;
        }
      }
      finish();
    } catch (err) {
      setErrors([err?.message || "Could not share this connection."]);
    } finally {
      setSubmitting(false);
    }
  };

  if (!connection) return null;

  return (
    <Modal
      isOpen={isOpen}
      onClose={close}
      title={`Share "${connection.name || connection.provider}"`}
      description="Give a workspace or one of its members access through this connection."
      footer={
        <>
          <Button variant="ghost" onClick={close} disabled={submitting}>
            Cancel
          </Button>
          {shared && (
            <Button
              variant="secondary"
              onClick={finish}
              disabled={submitting || Boolean(revokingId)}
            >
              Keep share without budget
            </Button>
          )}
          <Button variant="primary" onClick={submit} loading={submitting} disabled={submitDisabled}>
            {createdGrantId ? "Retry budget" : "Share"}
          </Button>
        </>
      }
    >
      <form
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (!submitDisabled) submit();
        }}
      >
        <section aria-label="Shared with" className="flex flex-col gap-2">
          <h3 className="text-sm font-semibold">Shared with</h3>
          {grantsLoading && grants.length === 0 ? (
            <p className="text-sm text-muted">Loading…</p>
          ) : grants.length === 0 && !grantsError ? (
            <p className="text-sm text-muted">Not shared yet.</p>
          ) : (
            <ul className="flex flex-col gap-1">
              {grants.map((grant) => {
                const label = grantGranteeLabel(grant, { workspaces, members });
                return (
                  <li key={grant.id} className="flex items-center justify-between gap-2">
                    <span className="min-w-0 truncate text-sm">
                      {label}
                      {Array.isArray(grant.allowedModels) && grant.allowedModels.length > 0
                        ? ` (${grant.allowedModels.length} models)`
                        : ""}
                    </span>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => revoke(grant)}
                      loading={revokingId === grant.id}
                      disabled={Boolean(revokingId) || submitting}
                      aria-label={`Stop sharing with ${label}`}
                    >
                      Revoke
                    </Button>
                  </li>
                );
              })}
            </ul>
          )}
          {grantsError && (
            <p role="alert" className="text-sm text-err">
              {grantsError}
            </p>
          )}
        </section>

        {noWorkspace ? (
          <Callout variant="warn">
            You manage no shared workspace. Only owners and managers of a shared workspace can share
            connections into it.
          </Callout>
        ) : (
          <fieldset disabled={shared} className="flex min-w-0 flex-col gap-4">
            <Select
              label="Share with"
              value={granteeType}
              onChange={(e) => toggleGranteeType(e.target.value)}
              options={[
                { value: "workspace", label: "A workspace" },
                { value: "user", label: "One member" },
              ]}
            />
            <Select
              label="Workspace"
              value={workspaceId}
              onChange={(e) => {
                setWorkspaceId(e.target.value);
                setGranteeUserId("");
              }}
              options={workspaceOptions}
            />
            {granteeType === "workspace" && workspaceOptions.length === 0 && (
              <Callout variant="info">
                This connection already belongs to your only shared workspace. Share it with one
                member instead, or create another shared workspace.
              </Callout>
            )}
            {granteeType === "user" && (
              <Select
                label="Member"
                value={granteeUserId}
                onChange={(e) => setGranteeUserId(e.target.value)}
                options={userOptions}
                placeholder={membersError ? membersError : "Choose a member"}
              />
            )}
            <Input
              label="Limit models (optional)"
              value={modelsText}
              onChange={(e) => setModelsText(e.target.value)}
              placeholder="anthropic/claude-sonnet-4, openai/gpt-4o"
              hint="Empty means all models on the connection."
            />
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <Input
                label="Requests per minute (optional)"
                value={rpm}
                onChange={(e) => setRpm(e.target.value)}
                inputMode="numeric"
                placeholder="60"
              />
              <Input
                label="Tokens per minute (optional)"
                value={tpm}
                onChange={(e) => setTpm(e.target.value)}
                inputMode="numeric"
                placeholder="100000"
              />
            </div>
          </fieldset>
        )}

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Input
            label="Budget limit, USD (optional)"
            value={budgetUsd}
            onChange={(e) => setBudgetUsd(e.target.value)}
            inputMode="decimal"
            placeholder="50"
            error={budgetError || undefined}
            disabled={grantDone}
          />
          <Select
            label="Budget window"
            placeholder={null}
            value={budgetWindow}
            onChange={(e) => setBudgetWindow(e.target.value)}
            disabled={grantDone}
            options={[
              { value: "day", label: "Daily (UTC)" },
              { value: "week", label: "Weekly (UTC)" },
              { value: "month", label: "Monthly (UTC)" },
              { value: "total", label: "Total" },
            ]}
          />
        </div>

        {personal && (
          <Callout variant="warn" title="Provider terms apply">
            <p className="text-sm">{connection.sharingWarning}</p>
            <p className="mt-2 text-sm">
              <span className="sr-only">Terms links: </span>
              {TERMS_LINKS.map((link, index) => (
                <span key={link.href}>
                  {index > 0 && ", "}
                  <a
                    href={link.href}
                    target="_blank"
                    rel="noreferrer"
                    className="font-semibold underline"
                  >
                    {link.label}
                  </a>
                </span>
              ))}
            </p>
            {!isInstanceAdmin ? (
              <p className="mt-2 text-sm font-semibold">
                Only an instance owner or admin can share a subscription connection.
              </p>
            ) : policyAllowed === false ? (
              <p className="mt-2 text-sm font-semibold">
                Sharing subscription connections is turned off for this instance. An owner or admin
                can enable it in Settings under Security.
              </p>
            ) : null}
            <Checkbox
              className="mt-3"
              checked={acknowledged}
              onChange={setAcknowledged}
              label="I have read the warning above and accept the provider terms."
              disabled={!isInstanceAdmin || policyAllowed !== true}
            />
          </Callout>
        )}

        {errors.length > 0 && (
          <div role="alert" className="flex flex-col gap-1">
            {errors.map((error) => (
              <p key={error} className="text-sm text-err">
                {error}
              </p>
            ))}
          </div>
        )}
      </form>
    </Modal>
  );
}
