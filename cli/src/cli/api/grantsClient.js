// Connection grant transport (YAN-3370): list and revoke on the running local
// server with the same host-local owner proof as client.js.
const client = require("./client");
const id = encodeURIComponent;
const grantsPath = (connectionId) => `/api/providers/${id(connectionId)}/grants`;

module.exports = {
  listGrants(connectionId) {
    return client.makeRequest("GET", grantsPath(connectionId));
  },
  revokeGrant(connectionId, grantId) {
    return client.makeRequest("DELETE", `${grantsPath(connectionId)}/${id(grantId)}`);
  },
};
