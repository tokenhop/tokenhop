"use client";

import { useMemo, useState } from "react";
import {
  useSetupCard,
  useSetupSettings,
  toManualConfigs,
  ApiKeySelect,
  EndpointSegmentedPicker,
  SetupScaffold,
  NotInstalledBlock,
  SetupRow,
  SingleModelRow,
  ModelSelectModal,
  ManualConfigModal,
  deriveToolStatus,
} from "./setupCard";
import { buildCodexConfig } from "@/lib/cliToolConfigs/codex";

/**
 * Codex CLI setup panel. Single model + subagent model override.
 * Writes ~/.codex/config.toml via /api/cli-tools/codex-settings.
 */
export default function CodexToolCard(props) {
  const { tool, baseUrl, apiKeys = [], activeProviders = [] } = props;
  const card = useSetupCard({
    ...props,
    statusUrl: "/api/cli-tools/codex-settings",
    toolId: "codex",
  });
  const { status } = card;
  const [subagentModalOpen, setSubagentModalOpen] = useState(false);

  const defaults = useMemo(
    () => ({ model: "", subagentModel: "", endpoint: "", apiKeyId: "" }),
    [],
  );
  // On the host, the installed config fills values the user hasn't saved yet.
  const disk = useMemo(
    () =>
      status?.installed
        ? {
            model: status.config?.match(/^model\s*=\s*"([^"]+)"/m)?.[1] || undefined,
            subagentModel:
              status.config?.match(/^default_subagent_model\s*=\s*"([^"]+)"/m)?.[1] || undefined,
          }
        : null,
    [status],
  );
  const setup = useSetupSettings({ ...props, toolId: "codex", status, defaults, disk });
  const subagentModel =
    typeof setup.values.subagentModel === "string" ? setup.values.subagentModel : "";

  const currentBaseUrl = status?.config?.match(/base_url\s*=\s*"([^"]+)"/)?.[1] || "";

  const handleApply = () =>
    card.apply({
      baseUrl: setup.effectiveBaseUrl,
      apiKey: setup.applyKey,
      model: setup.model,
      subagentModel: subagentModel || setup.model,
    });

  const getManualConfigs = () =>
    toManualConfigs(
      buildCodexConfig({
        baseUrl: setup.effectiveBaseUrl,
        apiKey: setup.manualKey,
        model: setup.model,
        subagentModel: subagentModel || setup.model,
      }),
    );

  return (
    <>
      <SetupScaffold
        tool={tool}
        status={deriveToolStatus(tool, status)}
        checking={card.checking || !setup.loaded}
        checkingLabel="Checking Codex CLI..."
        notInstalled={
          !card.checking && status && !status.installed && !status.error ? (
            <NotInstalledBlock
              toolName="Codex CLI"
              onManualConfig={() => card.setShowManualModal(true)}
              installCommand="npm install -g @openai/codex"
              installHint="Codex reads custom providers from ~/.codex/config.toml. Run codex to verify."
              guideOpen={card.showInstallGuide}
              onToggleGuide={() => card.setShowInstallGuide((v) => !v)}
            />
          ) : null
        }
        message={card.message}
        onApply={handleApply}
        applyDisabled={!setup.model}
        applying={card.applying}
        onReset={card.reset}
        resetting={card.restoring}
        onManualConfig={() => card.setShowManualModal(true)}
        manualConfigs={getManualConfigs()}
        fileHint="~/.codex/config.toml"
        {...setup.scaffoldProps("~/.codex/config.toml")}
      >
        <EndpointSegmentedPicker
          key={setup.pickerKey}
          value={setup.endpoint || baseUrl}
          {...setup.pickerProps}
          currentUrl={currentBaseUrl}
        />
        {currentBaseUrl && (
          <SetupRow label="Current" hint={currentBaseUrl}>
            <span className="truncate font-mono text-xs text-muted">{currentBaseUrl}</span>
          </SetupRow>
        )}
        <SetupRow label="API key">
          <ApiKeySelect
            value={setup.selectedApiKey}
            onChange={setup.onApiKeyChange}
            apiKeys={apiKeys}
            hashed={setup.hashed}
            existingConfigured={Boolean(status?.credentialConfigured)}
          />
          {setup.hashed && !setup.selectedApiKey?.trim() && (
            <span className="text-[11px] text-subtle">
              Manual configuration needs a pasted key — a stored one can't be shown.
            </span>
          )}
        </SetupRow>
        <SetupRow label="Model">
          <SingleModelRow
            value={setup.model}
            onChange={setup.setModel}
            onPick={() => card.setModalOpen(true)}
            pickDisabled={!activeProviders?.length}
          />
        </SetupRow>
        <SetupRow label="Subagent model">
          <SingleModelRow
            value={subagentModel}
            onChange={(v) => setup.setField("subagentModel", v)}
            onPick={() => setSubagentModalOpen(true)}
            pickDisabled={!activeProviders?.length}
            placeholder={setup.model || "provider/model-id (defaults to main model)"}
          />
        </SetupRow>
      </SetupScaffold>

      {card.modalOpen && (
        <ModelSelectModal
          isOpen={card.modalOpen}
          onClose={() => card.setModalOpen(false)}
          onSelect={(m) => {
            setup.setFields({
              model: m.value,
              ...(subagentModel ? {} : { subagentModel: m.value }),
            });
            card.setModalOpen(false);
          }}
          selectedModel={setup.model}
          activeProviders={activeProviders}
          modelAliases={card.modelAliases}
          title="Select model for Codex"
        />
      )}
      {subagentModalOpen && (
        <ModelSelectModal
          isOpen={subagentModalOpen}
          onClose={() => setSubagentModalOpen(false)}
          onSelect={(m) => {
            setup.setField("subagentModel", m.value);
            setSubagentModalOpen(false);
          }}
          selectedModel={subagentModel}
          activeProviders={activeProviders}
          modelAliases={card.modelAliases}
          title="Select subagent model for Codex"
        />
      )}
      <ManualConfigModal
        isOpen={card.showManualModal}
        onClose={() => card.setShowManualModal(false)}
        title="Codex CLI — Manual configuration"
        configs={getManualConfigs()}
      />
    </>
  );
}
