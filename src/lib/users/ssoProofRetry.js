// YAN-1238: a data-transfer proof is taken (removed) before the snapshot is
// read, so a wrong backup passphrase or a user mismatch used to cost a whole
// new identity-provider round trip. Those two failures happen before anything
// is written; for them only, the same proof goes back with its original expiry
// and from then on works for the same file only. Every other outcome (success,
// other errors, a crash) leaves the proof spent.
import { createHash } from "node:crypto";
import { TenancyError } from "./errors.js";
import { DATA_TRANSFER_PURPOSES, restoreProofSlot } from "./ssoProofState.js";

/** Response header: "true" when the request's proof is still usable. */
export const SSO_PROOF_RETAINED_HEADER = "x-tokenhop-sso-proof-retained";

// Thrown by the import cores before their first write.
const RETRYABLE_CODES = new Set([
  "PASSPHRASE_INVALID",
  "INSTANCE_PORTABLE_INVALID",
  "TRANSFER_PASSPHRASE_REQUIRED",
  "IMPORT_USER_MISMATCH",
]);
const IMPORT_PURPOSES = [
  DATA_TRANSFER_PURPOSES["instance.import"],
  DATA_TRANSFER_PURPOSES["workspace.import"],
];

// request -> { ref, slot, digest }: the proof this request has taken.
const taken = new WeakMap();

/** Remember the import proof `request` just consumed and passed live checks with. */
export function rememberTakenProof(request, ref, slot) {
  if (IMPORT_PURPOSES.includes(slot?.purpose)) taken.set(request, { ref, slot, digest: null });
}

function setDigest(entry, digest) {
  if (entry.slot.fileDigest && entry.slot.fileDigest !== digest) {
    throw new TenancyError("REAUTH_REQUIRED", "Fresh authentication required");
  }
  entry.digest = digest;
}

/**
 * Bind the request's SSO proof (if any) to a parsed snapshot. Call before the
 * import, and before anything edits `data`. A JSON request wraps the snapshot
 * with the auth fields, so its digest never equals a raw upload's: a retry has
 * to use the same upload mode.
 * @throws {TenancyError} REAUTH_REQUIRED when a retained proof meets another file
 */
export function bindProofToData(request, data) {
  const entry = taken.get(request);
  if (entry) setDigest(entry, createHash("sha256").update(JSON.stringify(data)).digest("hex"));
}

/**
 * Same for a raw upload: hashes chunks as the import core pulls them. The last
 * pull rejects with REAUTH_REQUIRED on another file, while the snapshot is only
 * staged. Without an SSO proof the body is returned as is.
 */
export function bindProofToStream(request, body) {
  const entry = taken.get(request);
  if (!entry || typeof body?.getReader !== "function") return body;
  return {
    [Symbol.asyncIterator]() {
      const reader = body.getReader();
      const hash = createHash("sha256");
      let cancelled = false;
      return {
        async next() {
          const chunk = await reader.read();
          // A cancel ends a pending read as "done" too: that is no full file.
          if (cancelled) return chunk;
          if (chunk.done) setDigest(entry, hash.digest("hex"));
          else hash.update(chunk.value);
          return chunk;
        },
        // Not a generator: this must reach the reader while a read is pending.
        async return() {
          cancelled = true;
          await reader.cancel();
          return { done: true, value: undefined };
        },
      };
    },
  };
}

/**
 * Put the request's file-bound proof back and say so on `response`. Only for a
 * request that has written nothing.
 */
export function retainProof(request, response) {
  const entry = taken.get(request);
  taken.delete(request);
  if (entry?.digest && restoreProofSlot(entry.ref, { ...entry.slot, fileDigest: entry.digest })) {
    response.headers.set(SSO_PROOF_RETAINED_HEADER, "true");
  }
  return response;
}

/** `retainProof` when the import failed with a retryable code, else spend it. */
export function retainProofOnFailure(request, err, response) {
  return RETRYABLE_CODES.has(err?.code) ? retainProof(request, response) : response;
}
