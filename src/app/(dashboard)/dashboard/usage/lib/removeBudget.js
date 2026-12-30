/**
 * DELETE one budget under its list URL (workspace or user). A 404 means it is
 * already gone, so it resolves and the caller's refetch shows the truth.
 * Throws with the route's error message otherwise.
 */
export async function removeBudget(listUrl, budgetId, request = fetch) {
  const res = await request(`${listUrl}/${encodeURIComponent(budgetId)}`, { method: "DELETE" });
  if (res.ok || res.status === 404) return;
  const data = await res.json().catch(() => null);
  throw new Error(data?.error || `Request failed (${res.status})`);
}
