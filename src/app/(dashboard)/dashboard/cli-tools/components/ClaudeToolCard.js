"use client";

import { useState, useEffect, useMemo } from "react";
import Badge from "@/shared/components/Badge";
import Checkbox from "@/shared/components/Checkbox";
import SegmentedControl from "@/shared/components/SegmentedControl";
import Tooltip from "@/shared/components/Tooltip";
import { ModelRow } from "./SetupScaffold";
import { buildClaudeConfig } from "@/lib/cliToolConfigs/claude";
import {
  useSetupCard,
  useSetupSettings,
  toManualConfigs,
  ApiKeySelect,
  EndpointSegmentedPicker,
  SetupScaffold,
  NotInstalledBlock,
  ModelSelectModal,
  ManualConfigModal,
  deriveToolStatus,
} from "./setupCard";
import { stripModelContextMarker } from "open-sse/utils/modelMarkers.js";
import { useCliScope } from "../hooks/useCliScope";
import { patchSettings } from "@/shared/utils/settingsApi";

// Auto-compact window presets (CLAUDE_CODE_AUTO_COMPACT_WINDOW, valid 100K–1M).
// UI shows the round number; the value written is nudged down 2K to stay safely
// under the upstream hard cap.
const AUTO_COMPACT_OPTIONS = [
  { label: "Default", value: "" },
  { label: "200K", value: "198000" },
  { label: "300K", value: "298000" },
  { label: "500K", value: "498000" },
  { label: "700K", value: "698000" },
];

export default function ClaudeToolCard(props) {
  const {
    tool,
    baseUrl,
    apiKeys = [],
    activeProviders = [],
    hasActiveProviders = false,
    modelAliases = {},
    ccFilterNaming: ccFilterNamingProp = false,
  } = props;
  const { ready: settingsReady, scope: settingsScope } = useCliScope();
  const card = useSetupCard({
    ...props,
    statusUrl: "/api/cli-tools/claude-settings",
    aliasesUrl: null,
    toolId: "claude",
  });
  const { status } = card;
  const [currentEditingAlias, setCurrentEditingAlias] = useState(null);
  const [ccFilterNaming, setCcFilterNaming] = useState(ccFilterNamingProp);

  // Shared (useToolSetupData) already loads /api/settings once; sync here.
  useEffect(() => {
    setCcFilterNaming(ccFilterNamingProp);
  }, [ccFilterNamingProp]);

  const defaults = useMemo(
    () => ({
      models: Object.fromEntries(
        (tool.defaultModels || []).map((m) => [m.alias, m.defaultValue || ""]),
      ),
      endpoint: "",
      apiKeyId: "",
      autoCompactWindow: "",
      oneMContext: false,
      exaMcpEnabled: false,
    }),
    [tool.defaultModels],
  );

  // On the host, the installed config fills fields the user hasn't saved yet.
  const disk = useMemo(() => {
    if (!status?.installed) return null;
    const env = status.settings?.env || {};
    return {
      models: Object.fromEntries(
        (tool.defaultModels || []).map((m) => [m.alias, env[m.envKey] || m.defaultValue || ""]),
      ),
      endpoint: env.ANTHROPIC_BASE_URL || undefined,
      apiKeyId: apiKeys.find((k) => k.key === env.ANTHROPIC_AUTH_TOKEN)?.id,
      autoCompactWindow: env.CLAUDE_CODE_AUTO_COMPACT_WINDOW || undefined,
      oneMContext: Boolean(tool.defaultModels?.some((m) => env[m.envKey]?.endsWith("[1m]"))),
      exaMcpEnabled: Boolean(status.exaMcpEnabled),
    };
  }, [status, tool.defaultModels, apiKeys]);

  const setup = useSetupSettings({
    ...props,
    toolId: "claude",
    status,
    defaults,
    disk,
    fallbackApiKey: status?.installed ? status.settings?.env?.ANTHROPIC_AUTH_TOKEN : "",
  });
  const { models: modelMappings, autoCompactWindow, oneMContext, exaMcpEnabled } = setup.values;

  const withContextMarker = (value, enabled) => {
    const { model } = stripModelContextMarker(value);
    return enabled ? `${model}[1m]` : model;
  };

  const handleOneMContextToggle = (enabled) => {
    const next = { ...modelMappings };
    tool.defaultModels?.forEach((m) => {
      if (next[m.alias]) next[m.alias] = withContextMarker(next[m.alias], enabled);
    });
    setup.setFields({ oneMContext: enabled, models: next });
  };

  const handleModelChange = (alias, val) => {
    setup.setField("models", { ...modelMappings, [alias]: val });
  };

  // Picked models follow the [1m] toggle; typed values stay as typed.
  const handleModelPick = (alias, val) => {
    handleModelChange(alias, val ? withContextMarker(val, oneMContext) : val);
  };

  const handleCcFilterNamingToggle = async (checked) => {
    // Scope unknown until auth status loads: never guess the endpoint.
    if (!settingsReady) return;
    const prev = ccFilterNaming;
    setCcFilterNaming(checked);
    try {
      await patchSettings({ ccFilterNaming: checked }, settingsScope);
    } catch {
      setCcFilterNaming(prev);
    }
  };

  const buildEnv = (apiKey) => {
    const env = { ANTHROPIC_BASE_URL: setup.effectiveBaseUrl };
    if (apiKey) env.ANTHROPIC_AUTH_TOKEN = apiKey;
    tool.defaultModels?.forEach((m) => {
      const target = modelMappings[m.alias];
      if (target && m.envKey) env[m.envKey] = target;
    });
    return env;
  };

  // Hashed storage with no pasted key leaves the token out: the server reuses
  // the credential on disk for the same destination, and 400s when it can't.
  const handleApply = () =>
    card.apply(
      { env: buildEnv(setup.applyKey), exaMcpEnabled, autoCompactWindow },
      setup.effectiveBaseUrl,
    );

  const getManualConfigs = () =>
    toManualConfigs(
      buildClaudeConfig({
        env: buildEnv(setup.manualKey),
        exaMcpEnabled,
        autoCompactWindow,
      }),
    );
  const isCombo = (val) => {
    const { model } = stripModelContextMarker(val || "");
    return Boolean(model && (modelAliases[model] || model.startsWith("claude-")));
  };

  return (
    <>
      <SetupScaffold
        tool={tool}
        status={deriveToolStatus(tool, status)}
        version={status?.installed ? "detected" : undefined}
        checking={card.checking || !setup.loaded}
        checkingLabel="Checking Claude CLI..."
        notInstalled={
          !card.checking && status && !status.installed && !status.error ? (
            <NotInstalledBlock
              toolName="Claude Code"
              onManualConfig={() => card.setShowManualModal(true)}
              installCommand="npm install -g @anthropic-ai/claude-code"
              installHint="After installation, run claude in a terminal to verify."
              guideOpen={card.showInstallGuide}
              onToggleGuide={() => card.setShowInstallGuide((v) => !v)}
            />
          ) : null
        }
        message={card.message}
        onApply={handleApply}
        applyDisabled={!hasActiveProviders}
        applying={card.applying}
        onReset={card.reset}
        resetDisabled={!status?.hasTokenhop}
        resetting={card.restoring}
        onManualConfig={() => card.setShowManualModal(true)}
        manualConfigs={getManualConfigs()}
        fileHint="~/.claude/settings.json"
        {...setup.scaffoldProps("~/.claude/settings.json")}
      >
        <EndpointSegmentedPicker
          key={setup.pickerKey}
          value={setup.endpoint || baseUrl}
          {...setup.pickerProps}
        />

        <div className="flex flex-col gap-1.5">
          <span className="text-xs font-semibold uppercase tracking-wider text-muted">API key</span>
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
        </div>

        <div className="flex flex-col gap-2">
          <span className="text-[13px] font-semibold text-text">Model mapping</span>
          {tool.defaultModels?.map((m) => (
            <ModelRow
              key={m.alias}
              label={m.name.replace("Claude ", "")}
              value={modelMappings[m.alias] || ""}
              onChange={(val) => handleModelChange(m.alias, val)}
              onPick={() => {
                setCurrentEditingAlias(m.alias);
                card.setModalOpen(true);
              }}
              pickDisabled={!hasActiveProviders}
              pickLabel={`Pick ${m.name}`}
              isCombo={isCombo(modelMappings[m.alias])}
            />
          ))}
        </div>

        <div className="flex flex-col gap-1.5">
          <span className="text-xs font-semibold uppercase tracking-wider text-muted">
            Auto-compact at
          </span>
          <SegmentedControl
            options={AUTO_COMPACT_OPTIONS}
            value={autoCompactWindow}
            onChange={(v) => setup.setField("autoCompactWindow", v)}
            aria-label="Auto-compact window"
            size="sm"
          />
        </div>

        <div className="flex flex-col gap-1 pt-1">
          <Checkbox
            checked={oneMContext}
            onChange={handleOneMContextToggle}
            label={
              <span className="inline-flex items-center gap-1.5">
                <span>Append [1m] to the model name</span>
                <Tooltip text="Claude Code otherwise assumes a 200K window. Only enable for models that accept 1M.">
                  <span
                    className="material-symbols-outlined text-[14px] text-subtle"
                    aria-hidden="true"
                  >
                    info
                  </span>
                </Tooltip>
              </span>
            }
          />
          <Checkbox
            checked={ccFilterNaming}
            onChange={handleCcFilterNamingToggle}
            label={
              <span className="inline-flex items-center gap-1.5">
                <span>Filter naming requests</span>
                <Badge variant="neutral" size="sm">
                  Server setting
                </Badge>
                <Tooltip text="Returns a local response to topic-naming turns, saving tokens.">
                  <span
                    className="material-symbols-outlined text-[14px] text-subtle"
                    aria-hidden="true"
                  >
                    info
                  </span>
                </Tooltip>
              </span>
            }
          />
          <Checkbox
            checked={exaMcpEnabled}
            onChange={(v) => setup.setField("exaMcpEnabled", v)}
            label={
              <span className="inline-flex items-center gap-1.5">
                <span>Add Exa MCP for web search</span>
                <Tooltip text="Injects Exa MCP into ~/.claude.json so non-Claude models gain web search.">
                  <span
                    className="material-symbols-outlined text-[14px] text-subtle"
                    aria-hidden="true"
                  >
                    info
                  </span>
                </Tooltip>
              </span>
            }
          />
        </div>
      </SetupScaffold>

      {card.modalOpen && (
        <ModelSelectModal
          isOpen={card.modalOpen}
          onClose={() => card.setModalOpen(false)}
          onSelect={(m) => {
            if (currentEditingAlias) handleModelPick(currentEditingAlias, m.value);
          }}
          selectedModel={currentEditingAlias ? modelMappings[currentEditingAlias] : null}
          activeProviders={activeProviders}
          modelAliases={modelAliases}
          title={`Select model for ${currentEditingAlias}`}
        />
      )}

      <ManualConfigModal
        isOpen={card.showManualModal}
        onClose={() => card.setShowManualModal(false)}
        title="Claude Code — Manual configuration"
        configs={getManualConfigs()}
      />
    </>
  );
}
