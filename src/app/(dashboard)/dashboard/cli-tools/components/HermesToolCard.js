"use client";

import { buildHermesConfig } from "@/lib/cliToolConfigs/hermes";
import { loopbackBaseUrl } from "./setupCard";
import SingleModelToolCard from "./SingleModelToolCard";

const CONFIG = {
  toolId: "hermes",
  statusUrl: "/api/cli-tools/hermes-settings",
  fileHint: "~/.hermes/config.yaml",
  checking: { label: "Checking Hermes Agent..." },
  install: {
    name: "Hermes Agent",
    command:
      "curl -fsSL https://raw.githubusercontent.com/NousResearch/hermes-agent/main/scripts/install.sh | bash",
  },
  model: { label: "Default model", title: "Select model for Hermes Agent" },
  manual: { title: "Hermes Agent — Manual configuration" },
  buildConfig: buildHermesConfig,
  getDisk: (status) => ({ model: status.settings?.model?.default || undefined }),
  getCurrentUrl: (status) => status?.settings?.model?.base_url,
  normalizeBaseUrl: loopbackBaseUrl,
};

/**
 * Hermes Agent setup panel; localhost is normalized to 127.0.0.1.
 * Writes ~/.hermes/config.yaml + ~/.hermes/.env.
 */
export default function HermesToolCard(props) {
  return <SingleModelToolCard {...props} config={CONFIG} />;
}
