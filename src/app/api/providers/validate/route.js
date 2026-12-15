import { NextResponse } from "next/server";
import { getProviderNodeByIdUnscoped, getNode } from "@/lib/db/index.js";
import { principalScope } from "@/lib/users/workspaceScope.js";
import {
  isOpenAICompatibleProvider,
  isAnthropicCompatibleProvider,
  isCustomEmbeddingProvider,
  AI_PROVIDERS,
} from "@/shared/constants/providers";
import { normalizeProviderId } from "@/lib/providerNormalization";
import { probeProviderKey } from "@/lib/providerKeyProbes";

const NODE_LABELS = [
  [isOpenAICompatibleProvider, "OpenAI Compatible"],
  [isCustomEmbeddingProvider, "Custom Embedding"],
  [isAnthropicCompatibleProvider, "Anthropic Compatible"],
];

// POST /api/providers/validate - Validate API key with provider
export async function POST(request) {
  // YAN-361: switch on, a node in another workspace reads as not found.
  const scope = await principalScope();
  if (scope instanceof Response) return scope;
  const nodeById = (id) => (scope ? getNode(scope.ctx, id) : getProviderNodeByIdUnscoped(id));
  try {
    const body = await request.json();
    const provider = normalizeProviderId(body.provider);
    const { apiKey } = body;
    let providerSpecificData = body.providerSpecificData || {};
    let defaultModel;

    const isNoAuth = AI_PROVIDERS[provider]?.noAuth === true;
    if (!provider || (!apiKey && provider !== "ollama-local" && !isNoAuth)) {
      return NextResponse.json({ error: "Provider and API key required" }, { status: 400 });
    }

    // Compatible nodes are probed at the node's own baseUrl, as the re-test does.
    const nodeLabel = NODE_LABELS.find(([matches]) => matches(provider))?.[1];
    if (nodeLabel) {
      const node = await nodeById(provider);
      if (!node) {
        return NextResponse.json({ error: `${nodeLabel} node not found` }, { status: 404 });
      }
      providerSpecificData = { ...providerSpecificData, baseUrl: node.baseUrl };
      defaultModel = node.defaultModel;
    }

    let probe;
    try {
      // Same probe as the saved-connection re-test (YAN-674, YAN-3492).
      probe = await probeProviderKey({ provider, apiKey, providerSpecificData, defaultModel });
    } catch (err) {
      probe = { valid: false, error: err.message };
    }
    if (probe === null) {
      return NextResponse.json({ error: "Provider validation not supported" }, { status: 400 });
    }

    return NextResponse.json({
      valid: probe.valid,
      error: probe.valid ? null : probe.error || "Invalid API key",
    });
  } catch (error) {
    console.log("Error validating API key:", error);
    return NextResponse.json({ error: "Validation failed" }, { status: 500 });
  }
}
