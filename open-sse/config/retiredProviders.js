// Providers removed from tokenhop (YAN-3215). Saved connections and stored
// model ids that name them must fail loudly, not silently: requests get a
// clear error that names the replacement, routing skips their connections,
// and the dashboard shows a notice. Stored credentials are never deleted
// automatically; the user removes them.

/** @type {Record<string, {name: string, aliases: string[], replacement: string, replacementName: string}>} */
export const RETIRED_PROVIDERS = {
  cursor: {
    name: "Cursor IDE",
    aliases: ["cu"],
    replacement: "grok-cli",
    replacementName: "Grok CLI (Grok Build)",
  },
};

const BY_ID_OR_ALIAS = new Map();
for (const [id, entry] of Object.entries(RETIRED_PROVIDERS)) {
  BY_ID_OR_ALIAS.set(id, id);
  for (const alias of entry.aliases) BY_ID_OR_ALIAS.set(alias, id);
}

/**
 * The retired provider id for an id or alias, else null.
 * @param {string|null|undefined} idOrAlias
 * @returns {string|null}
 */
export function retiredProviderId(idOrAlias) {
  return (typeof idOrAlias === "string" && BY_ID_OR_ALIAS.get(idOrAlias)) || null;
}

/** True when the id or alias names a removed provider. */
export function isRetiredProvider(idOrAlias) {
  return retiredProviderId(idOrAlias) !== null;
}

/**
 * User-facing notice for a retired provider, or null.
 * @param {string|null|undefined} idOrAlias
 * @returns {string|null}
 */
export function retiredProviderMessage(idOrAlias) {
  const id = retiredProviderId(idOrAlias);
  if (!id) return null;
  const { name, replacementName } = RETIRED_PROVIDERS[id];
  return `${name} is no longer supported. Use ${replacementName} instead: connect it on the Providers page and pick its models. Saved ${name} connections are kept until you delete them.`;
}

/**
 * Saved connections of removed providers, grouped per provider, for the
 * dashboard notice. Order follows RETIRED_PROVIDERS.
 * @param {Array<{id: string, provider: string}>} connections
 * @returns {Array<{id: string, name: string, message: string, connections: Array}>}
 */
export function groupRetiredConnections(connections) {
  const list = Array.isArray(connections) ? connections : [];
  return Object.keys(RETIRED_PROVIDERS)
    .map((id) => ({
      id,
      name: RETIRED_PROVIDERS[id].name,
      replacement: RETIRED_PROVIDERS[id].replacement,
      message: retiredProviderMessage(id),
      connections: list.filter((c) => retiredProviderId(c?.provider) === id),
    }))
    .filter((group) => group.connections.length > 0);
}
