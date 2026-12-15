/**
 * `grants` — list and revoke a connection's grants on the running local
 * server (YAN-3370). Uses the host-local CLI token (acts as instance owner);
 * the token is never printed. Creating a grant stays in the dashboard, where
 * the provider-terms acknowledgement is shown.
 */
const { requireShared } = require("../utils/requireShared");
const baseApi = require("../api/client");
const baseGrants = require("../api/grantsClient");
const run_ = require("./_runApi");

const { ACTIVE } = requireShared("brand");
const BIN = ACTIVE.npmPackage;
const { table } = run_;
const need = (args, n, usage) => run_.need(args, n, `${BIN} ${usage}`);

const HELP = `
Usage: ${BIN} grants <command> [options]

  list <connectionId> [--all] [--json]   Who has access (active grants; --all adds revoked)
  revoke <connectionId> <grantId>        Stop sharing; takes effect on the next request

Options: -p, --port <port>  Server port (default 20128); -h, --help
Requires TOKENHOP_MULTI_USER=on. The CLI token is host-local and acts as the owner.
Share a connection from the dashboard (Providers → Share).
`;

/** One printable row per grant: grantee kind and id, limits, state. */
function grantRow(grant) {
  return {
    id: grant.id,
    grantee: grant.workspaceId ? `workspace:${grant.workspaceId}` : `user:${grant.userId}`,
    models: Array.isArray(grant.allowedModels) ? grant.allowedModels.length : "all",
    rpm: grant.rpm ?? "-",
    tpm: grant.tpm ?? "-",
    status: grant.revokedAt ? "revoked" : "active",
  };
}

async function grantsCommand(opts, grants) {
  const [cmd, connectionId, grantId] = opts.args;
  if (cmd === "list") {
    need(opts.args, 2, "grants list <connectionId>");
    const res = await grants.listGrants(connectionId);
    if (!res.success) return res;
    const all = Array.isArray(res.data?.grants) ? res.data.grants : [];
    const shown = opts.all ? all : all.filter((g) => !g.revokedAt);
    if (opts.json) console.log(JSON.stringify({ grants: shown }, null, 2));
    else if (shown.length === 0) console.log("Not shared.");
    else table(shown.map(grantRow), ["id", "grantee", "models", "rpm", "tpm", "status"]);
    return res;
  }
  if (cmd === "revoke") {
    need(opts.args, 3, "grants revoke <connectionId> <grantId>");
    const res = await grants.revokeGrant(connectionId, grantId);
    if (res.success) console.log(`Revoked ${grantId}.`);
    return res;
  }
  throw new Error(`Unknown command: ${cmd ?? "(none)"}`);
}

async function run(argv, deps = {}) {
  const grants = deps.grants ?? baseGrants;
  const client = deps.api ?? baseApi;
  let opts;
  try {
    const all = argv.includes("--all");
    opts = run_.parseArgs(
      argv.filter((a) => a !== "--all"),
      ["json"],
    );
    opts.all = all;
    if (opts.help || !opts.args.length) {
      console.log(HELP);
      return opts.help ? 0 : 1;
    }
    run_.configure(opts.port, client);
    const res = await grantsCommand(opts, grants);
    if (res?.success === false) throw new Error(run_.describeError(res, opts.port));
    return 0;
  } catch (err) {
    console.error(`❌ ${err.message}`);
    return 1;
  }
}

module.exports = { run, grantRow };
