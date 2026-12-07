"use client";

import { useMemo } from "react";
import {
  useSetupCard,
  useSetupSettings,
  resolveApiKey,
  manualApiKey,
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
import { buildDeepSeekTuiConfig } from "@/lib/cliToolConfigs/deepseekTui";

const ENDPOINT = "/api/cli-tools/deepseek-tui-settings";

/**
 * DeepSeek TUI setup panel. Single model in the [providers.openai] TOML
 * section. Writes ~/.deepseek/config.toml.
 */
export default function DeepSeekTuiToolCard({
  tool,
  baseUrl,
  apiKeys = [],
  activeProviders = [],
  tunnelEnabled = false,
  tunnelPublicUrl = "",
  tailscaleEnabled = false,
  tailscaleUrl = "",
  onStatusUpdate,
  hashedContext = false,
}) {
  const card = useSetupCard({
    statusUrl: ENDPOINT,
    onStatusUpdate,
    toolId: "deepseek-tui",
    tunnelPublicUrl,
    tailscaleUrl,
  });
  const { status } = card;
  // YAN-363: this route reports storage/credentialConfigured directly; the
  // shared context only breaks ties. Hashed: pasted key or omission — the
  // server preserves the disk credential for an unchanged destination.
  const hashed = status?.storage === "hashed" || hashedContext;
  const defaults = useMemo(
    () => ({
      model: tool.defaultModels?.[0]?.defaultValue || "",
      endpoint: "",
      apiKeyId: "",
    }),
    [tool.defaultModels],
  );
  // On the host, the installed config fills values the user hasn't saved yet.
  const disk = useMemo(
    () =>
      status?.installed
        ? {
            model: status.settings?.["providers.openai"]?.model || undefined,
            apiKeyId: apiKeys.find((k) => k.key === status.settings?.["providers.openai"]?.api_key)
              ?.id,
          }
        : null,
    [status, apiKeys],
  );
  const endpointContext = useMemo(
    () => ({
      tunnelEnabled,
      tunnelPublicUrl,
      tailscaleEnabled,
      tailscaleUrl,
      requiresExternalUrl: tool.requiresExternalUrl,
    }),
    [tunnelEnabled, tunnelPublicUrl, tailscaleEnabled, tailscaleUrl, tool.requiresExternalUrl],
  );
  const setup = useSetupSettings({
    toolId: "deepseek-tui",
    apiKeys,
    defaults,
    disk,
    endpointContext,
  });

  const currentBaseUrl = status?.settings?.["providers.openai"]?.base_url || "";

  const getEffectiveBaseUrl = () => {
    const u = (setup.endpoint || baseUrl || "http://127.0.0.1:20128/v1").replace(
      "://localhost",
      "://127.0.0.1",
    );
    return u.endsWith("/v1") ? u : `${u}/v1`;
  };

  const handleApply = () => {
    return card.apply({
      baseUrl: getEffectiveBaseUrl(),
      apiKey: resolveApiKey(setup.selectedApiKey, apiKeys, { hashed }),
      model: setup.model,
    });
  };

  const getManualConfigs = () =>
    toManualConfigs(
      buildDeepSeekTuiConfig({
        baseUrl: getEffectiveBaseUrl(),
        apiKey: manualApiKey(setup.selectedApiKey, apiKeys, { hashed }),
        model: setup.model,
      }),
    );

  return (
    <>
      <SetupScaffold
        tool={tool}
        status={deriveToolStatus(tool, card.status)}
        checking={card.checking || !setup.loaded}
        checkingLabel="Checking DeepSeek TUI..."
        notInstalled={
          !card.checking && status && !status.installed && !status.error ? (
            <NotInstalledBlock
              toolName="DeepSeek TUI"
              onManualConfig={() => card.setShowManualModal(true)}
              installCommand="npm install -g deepseek-tui"
              installHint="After installation, run deepseek to verify."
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
        resetDisabled={!status?.hasTokenhop}
        resetting={card.restoring}
        onManualConfig={() => card.setShowManualModal(true)}
        manualConfigs={getManualConfigs()}
        fileHint="~/.deepseek/config.toml"
        {...setup.scaffoldProps("~/.deepseek/config.toml")}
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
        {tool?.notes && tool.notes.length > 0 && (
          <p className="text-xs text-muted">{tool.notes.map((n) => n.text).join(" ")}</p>
        )}
        <SetupRow label="API key">
          <ApiKeySelect
            value={setup.selectedApiKey}
            onChange={setup.onApiKeyChange}
            apiKeys={apiKeys}
            hashed={hashed}
            existingConfigured={Boolean(status?.credentialConfigured)}
          />
          {hashed && !setup.selectedApiKey?.trim() && (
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
      </SetupScaffold>

      {card.modalOpen && (
        <ModelSelectModal
          isOpen={card.modalOpen}
          onClose={() => card.setModalOpen(false)}
          onSelect={(m) => {
            setup.setModel(m.value);
            card.setModalOpen(false);
          }}
          selectedModel={setup.model}
          activeProviders={activeProviders}
          modelAliases={card.modelAliases}
          title="Select model for DeepSeek TUI"
        />
      )}
      <ManualConfigModal
        isOpen={card.showManualModal}
        onClose={() => card.setShowManualModal(false)}
        title="DeepSeek TUI — Manual configuration"
        configs={getManualConfigs()}
      />
    </>
  );
}
