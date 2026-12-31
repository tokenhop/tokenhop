import { extractApiKey } from "./auth.js";
import { authorizeGatewayTarget, resolveGatewayAuth } from "@/lib/auth/gatewayAuth.js";
import { getEffectivePreferences } from "@/lib/db/index.js";
import { getGatewayCombos } from "@/lib/auth/gatewayResources.js";
import { comboRotationKey, comboStrategyFor } from "@/lib/comboKeys.js";
import { resolveProviderId } from "@/shared/constants/providers.js";
import { errorResponse } from "open-sse/utils/error.js";
import { HTTP_STATUS } from "open-sse/config/runtimeConfig.js";
import * as log from "../utils/logger.js";
import { handleComboChat, getComboModelsFromData } from "open-sse/services/combo.js";
import { loadComboHeadroomFn } from "./comboHeadroom.js";

/** /v1/models/web advertises web providers as "{alias}/search" and "{alias}/fetch". */
export function stripWebSuffix(providerInput, kind) {
  const suffix = `/${kind}`;
  return providerInput.endsWith(suffix) ? providerInput.slice(0, -suffix.length) : providerInput;
}

/**
 * Shared entry for web search and web fetch: parse, authenticate, validate,
 * expand combos, then hand each provider to `handleSingle`.
 * Provider IS the model (no model field).
 *
 * @param {Request} request
 * @param {object} options
 * @param {"search"|"fetch"} options.kind - capability suffix in model IDs
 * @param {string} options.tag - log tag
 * @param {(body: object) => Response|null|Promise<Response|null>} options.validate -
 *   endpoint-specific body checks, run after auth; returns the error response
 * @param {Function} options.handleSingle - (body, providerInput, request, gateway, apiKey)
 */
export async function handleWebRequest(request, { kind, tag, validate, handleSingle }) {
  let body;
  try {
    body = await request.json();
  } catch {
    log.warn(tag, "Invalid JSON body");
    return errorResponse(HTTP_STATUS.BAD_REQUEST, "Invalid JSON body");
  }

  const url = new URL(request.url);
  // Accept either `provider` or `model` (the UI sends `model`: provider IS the model here)
  const providerInput = body.provider || body.model;

  log.request("POST", `${url.pathname} | ${providerInput}`);

  // YAN-363 shared gateway auth: hashed-storage bearer keys resolve to a
  // workspace principal; legacy storage keeps today's raw-key behavior.
  const auth = await resolveGatewayAuth(request);
  if (auth instanceof Response) return auth;
  const gateway = auth.principal;
  const apiKey = auth.legacy ? extractApiKey(request) : null;
  if (apiKey) {
    log.debug("AUTH", `API Key: ${log.maskKey(apiKey)}`);
  } else if (!auth.legacy) {
    log.debug("AUTH", `Gateway principal: ${gateway?.via || "unknown"}`);
  } else {
    log.debug("AUTH", "No API key provided (local mode)");
  }

  if (!providerInput || typeof providerInput !== "string") {
    log.warn(tag, "Missing provider/model");
    return errorResponse(HTTP_STATUS.BAD_REQUEST, "Missing required field: provider (or model)");
  }

  const invalid = await validate(body);
  if (invalid) return invalid;

  // Combo expansion: providerInput may be a combo name → run fallback/round-robin across providers
  // YAN-364: a principal reads only its workspace's combos (no global fallback).
  const combos = await getGatewayCombos(gateway);
  // Authorize the requested combo ID first: a key scoped to other models
  // must 403 before expansion runs zero upstream for forbidden members.
  if (gateway && !providerInput.includes("/")) {
    const combo = combos.find((c) => c.name === providerInput);
    if (combo) {
      const denied = authorizeGatewayTarget(gateway, { comboId: combo.id });
      if (denied) return denied;
    }
  }
  const comboModels = getComboModelsFromData(providerInput, combos);
  if (comboModels) {
    // Combo fallback treats upstream 403 as retryable. Reject scoped leaves
    // before dispatch so authorization denial never enters that loop.
    for (const member of comboModels) {
      const providerId = resolveProviderId(stripWebSuffix(member, kind));
      const denied = authorizeGatewayTarget(gateway, { modelId: `${providerId}/${kind}` });
      if (denied) return denied;
    }
    const settings = await getEffectivePreferences(gateway);
    const {
      strategy: comboStrategy,
      stickyLimit: comboStickyLimit,
      weights: comboWeights,
    } = comboStrategyFor(
      settings,
      gateway,
      combos.find((c) => c.name === providerInput) ?? {
        id: providerInput,
        name: providerInput,
      },
    );
    const headroomFn = comboStrategy === "weighted" ? await loadComboHeadroomFn() : undefined;
    log.info(
      tag,
      `Combo "${providerInput}" with ${comboModels.length} providers (strategy: ${comboStrategy}, sticky: ${comboStickyLimit})`,
    );
    return handleComboChat({
      body,
      models: comboModels,
      handleSingleModel: (b, m) => handleSingle(b, m, request, gateway, apiKey),
      log,
      comboName: comboRotationKey(gateway?.workspaceId, providerInput),
      comboStrategy,
      comboStickyLimit,
      comboWeights,
      headroomFn,
    });
  }

  return handleSingle(body, providerInput, request, gateway, apiKey);
}
