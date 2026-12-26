"use client";

import { buildKiloConfig } from "@/lib/cliToolConfigs/kilo";
import SingleModelToolCard from "./SingleModelToolCard";

const CONFIG = {
  toolId: "kilo",
  statusUrl: "/api/cli-tools/kilo-settings",
  fileHint: "~/.local/share/kilo/auth.json",
  checking: { label: "Checking Kilo Code..." },
  install: {
    name: "Kilo Code",
    hint: "Install Kilo Code from kilocode.ai or the VS Code extension marketplace.",
    body: (
      <p className="text-[13px] text-muted">
        Install Kilo Code from{" "}
        <a
          className="text-coral-ink underline"
          href="https://kilocode.ai"
          target="_blank"
          rel="noreferrer"
        >
          kilocode.ai
        </a>{" "}
        or the VS Code extension marketplace.
      </p>
    ),
  },
  model: { label: "Model", title: "Select model for Kilo Code" },
  manual: { title: "Kilo Code — Manual configuration" },
  buildConfig: buildKiloConfig,
  hasCredential: (status) => status?.hasTokenhop === true,
  alwaysResettable: true,
};

/**
 * Kilo Code setup panel. Status is binary (hasTokenhop), with no on-disk
 * values. Writes ~/.local/share/kilo/auth.json via /api/cli-tools/kilo-settings.
 */
export default function KiloToolCard(props) {
  return <SingleModelToolCard {...props} config={CONFIG} />;
}
