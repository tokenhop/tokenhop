/**
 * TLS options for the MITM passthrough's connection to the real upstream.
 *
 * The passthrough forwards the IDE's own headers, including its bearer or
 * OAuth token, and dials the upstream by an IP from a plain DNS query. The
 * certificate must therefore be verified: Node checks it against `servername`
 * (not the IP), using Node's bundled Mozilla CA store plus NODE_EXTRA_CA_CERTS
 * (for corporate TLS proxies). The OS CA store is used only when Node runs
 * with NODE_USE_SYSTEM_CA=1 or --use-system-ca. Never add
 * `rejectUnauthorized: false` here.
 */
function upstreamTlsOptions(ip, servername, port = 443) {
  return { host: ip, port, servername };
}

module.exports = { upstreamTlsOptions };
