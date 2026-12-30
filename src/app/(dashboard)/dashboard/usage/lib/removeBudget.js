/**
 * DELETE one budget under its list URL (workspace or user). "Budget not found"
 * means it is already gone, so it resolves and the caller's refetch shows the
 * truth. Any other failure (including the feature-off 404) throws with the
 * route's error message.
 */
export async function removeBudget(listUrl, budgetId, request = fetch) {
  const res = await request(`${listUrl}/${encodeURIComponent(budgetId)}`, { method: "DELETE" });
  if (res.ok) return;
  const data = await res.json().catch(() => null);
  if (res.status === 404 && data?.error === "Budget not found") return;
  throw new Error(data?.error || `Request failed (${res.status})`);
}
