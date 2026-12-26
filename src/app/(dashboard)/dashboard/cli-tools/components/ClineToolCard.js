"use client";

import { buildClineConfig } from "@/lib/cliToolConfigs/cline";
import SingleModelToolCard from "./SingleModelToolCard";

const CONFIG = {
  toolId: "cline",
  statusUrl: "/api/cli-tools/cline-settings",
  fileHint: "~/.cline/data/globalState.json",
  checking: { label: "Checking Cline..." },
  install: {
    name: "Cline",
    hint: "Install the Cline VS Code extension or CLI from docs.cline.bot.",
    body: (
      <p className="text-[13px] text-muted">
        Install Cline from{" "}
        <a
          className="text-coral-ink underline"
          href="https://docs.cline.bot/"
          target="_blank"
          rel="noreferrer"
        >
          docs.cline.bot
        </a>
        .
      </p>
    ),
  },
  model: { label: "Model", title: "Select model for Cline" },
  manual: { title: "Cline — Manual configuration" },
  buildConfig: buildClineConfig,
  getDisk: (status) => ({ model: status.settings?.openAiModelId || undefined }),
  getCurrentUrl: (status) => status?.settings?.openAiBaseUrl,
  hasCredential: (status) => status?.hasTokenhop === true,
  alwaysResettable: true,
};

/**
 * Cline setup panel. Writes openAiBaseUrl without trailing /v1 to
 * ~/.cline/data/globalState.json via /api/cli-tools/cline-settings.
 */
export default function ClineToolCard(props) {
  return <SingleModelToolCard {...props} config={CONFIG} />;
}
