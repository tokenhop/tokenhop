"use client";

import { buildDeepSeekTuiConfig } from "@/lib/cliToolConfigs/deepseekTui";
import { loopbackBaseUrl } from "./setupCard";
import SingleModelToolCard from "./SingleModelToolCard";

const CONFIG = {
  toolId: "deepseek-tui",
  statusUrl: "/api/cli-tools/deepseek-tui-settings",
  fileHint: "~/.deepseek/config.toml",
  checking: { label: "Checking DeepSeek TUI..." },
  install: {
    name: "DeepSeek TUI",
    command: "npm install -g deepseek-tui",
    hint: "After installation, run deepseek to verify.",
  },
  model: { label: "Model", title: "Select model for DeepSeek TUI" },
  manual: { title: "DeepSeek TUI — Manual configuration" },
  showNotes: true,
  buildConfig: buildDeepSeekTuiConfig,
  getDefaultModel: (tool) => tool.defaultModels?.[0]?.defaultValue,
  getDisk: (status, apiKeys) => {
    const provider = status.settings?.["providers.openai"];
    return {
      model: provider?.model || undefined,
      apiKeyId: apiKeys.find((k) => k.key === provider?.api_key)?.id,
    };
  },
  getCurrentUrl: (status) => status?.settings?.["providers.openai"]?.base_url,
  normalizeBaseUrl: loopbackBaseUrl,
};

/**
 * DeepSeek TUI setup panel. The model lives in the [providers.openai] TOML
 * section of ~/.deepseek/config.toml.
 */
export default function DeepSeekTuiToolCard(props) {
  return <SingleModelToolCard {...props} config={CONFIG} />;
}
