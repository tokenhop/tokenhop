"use client";

import { CLIENT_KEY, findClientEntry } from "@/lib/cliToolBrand";
import { buildJcodeConfig, JCODE_DEFAULT_MODEL } from "@/lib/cliToolConfigs/jcode";
import { loopbackBaseUrl } from "./setupCard";
import SingleModelToolCard from "./SingleModelToolCard";

const CONFIG = {
  toolId: "jcode",
  statusUrl: "/api/cli-tools/jcode-settings",
  fileHint: "~/.jcode/config.toml",
  checking: { label: "Checking jcode CLI..." },
  install: {
    name: "jcode",
    command:
      "curl -fsSL https://raw.githubusercontent.com/1jehuang/jcode/master/scripts/install.sh | bash",
    hint: "jcode is a Rust-based coding agent. Install it to enable automatic configuration.",
  },
  model: {
    label: "Default model",
    title: "Select model for jcode",
    placeholder: JCODE_DEFAULT_MODEL,
  },
  manual: { title: "jcode — Manual Configuration" },
  buildConfig: buildJcodeConfig,
  getDefaultModel: () => JCODE_DEFAULT_MODEL,
  getDisk: (status, apiKeys) => ({
    model: findClientEntry(status.config?.providers)?.default_model || undefined,
    apiKeyId: apiKeys.find((k) => k.key === status.envApiKey)?.id,
  }),
  getCurrentUrl: (status) => findClientEntry(status?.config?.providers)?.base_url,
  toBody: ({ model }) => ({ models: model ? [model] : [] }),
  normalizeBaseUrl: loopbackBaseUrl,
  renderFooter: ({ model }) => (
    <p className="font-mono text-xs text-muted">
      jcode --provider-profile {CLIENT_KEY}
      {model ? ` --model ${model}` : ""}
    </p>
  ),
};

/**
 * jcode setup panel, with a usage hint.
 * Writes ~/.jcode/config.toml + ~/.config/jcode/provider-<brand>.env.
 */
export default function JcodeToolCard(props) {
  return <SingleModelToolCard {...props} config={CONFIG} />;
}
