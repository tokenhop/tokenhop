"use client";

import { useMemo } from "react";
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

const modelBody = ({ model }) => ({ model });

/**
 * Setup panel for tools whose config holds one model. Each tool's card file
 * passes a module-level `config`; everything else is shared.
 *
 * User-facing copy sits under `label` / `title` / `hint` / `placeholder` keys
 * because scripts/i18n-literals.mjs only extracts object literals with those keys.
 *
 * @param {object} props Card props from ToolSetupPanel plus:
 * @param {object} props.config
 * @param {string} props.config.toolId
 * @param {string} props.config.statusUrl Settings route (GET status, POST apply, DELETE reset).
 * @param {string} props.config.fileHint File that Apply writes.
 * @param {{ label: string }} props.config.checking
 * @param {{ name: string, command?: string, hint?: string, body?: React.ReactNode }} props.config.install
 * @param {{ label: string, title: string, placeholder?: string }} props.config.model Model row and picker.
 * @param {{ title: string }} props.config.manual Manual configuration dialog.
 * @param {(input: { baseUrl: string, apiKey: string, model: string }) => ?object[]} props.config.buildConfig
 * @param {(tool: object) => string} [props.config.getDefaultModel]
 * @param {(status: object, apiKeys: object[]) => object} [props.config.getDisk] Values of an installed config.
 * @param {(status: ?object) => ?string} [props.config.getCurrentUrl] Base URL in the installed config.
 * @param {(status: ?object) => boolean} [props.config.hasCredential] The tool's config already holds a key.
 * @param {(values: { model: string }) => object} [props.config.toBody] Model part of the POST body.
 * @param {(url: string) => string} [props.config.normalizeBaseUrl]
 * @param {boolean} [props.config.alwaysResettable] Keep Reset enabled without a detected config.
 * @param {boolean} [props.config.showNotes] Show the tool's notes above the API key.
 * @param {(values: { model: string }) => React.ReactNode} [props.config.renderFooter]
 */
export default function SingleModelToolCard({ config, ...props }) {
  const { tool, baseUrl, apiKeys = [], activeProviders = [] } = props;
  const { toolId, statusUrl, fileHint, install, getDisk, getDefaultModel } = config;
  const card = useSetupCard({ ...props, toolId, statusUrl });
  const { status } = card;
  const defaults = useMemo(
    () => ({ model: getDefaultModel?.(tool) || "", endpoint: "", apiKeyId: "" }),
    [getDefaultModel, tool],
  );
  // On the host, the installed config fills values the user hasn't saved yet.
  const disk = useMemo(
    () => (status?.installed && getDisk ? getDisk(status, apiKeys) : null),
    [status, apiKeys, getDisk],
  );
  const setup = useSetupSettings({
    ...props,
    toolId,
    status,
    defaults,
    disk,
    normalizeBaseUrl: config.normalizeBaseUrl,
  });
  const { model, hashed } = setup;
  const currentBaseUrl = config.getCurrentUrl?.(status) || "";
  const hasCredential = config.hasCredential
    ? config.hasCredential(status)
    : Boolean(status?.credentialConfigured);

  const handleApply = () =>
    card.apply({
      baseUrl: setup.effectiveBaseUrl,
      apiKey: setup.applyKey,
      ...(config.toBody || modelBody)({ model }),
    });

  const manualConfigs = toManualConfigs(
    config.buildConfig({ baseUrl: setup.effectiveBaseUrl, apiKey: setup.manualKey, model }),
  );

  return (
    <>
      <SetupScaffold
        tool={tool}
        status={deriveToolStatus(tool, status)}
        checking={card.checking || !setup.loaded}
        checkingLabel={config.checking.label}
        notInstalled={
          !card.checking && status && !status.installed && !status.error ? (
            <NotInstalledBlock
              toolName={install.name}
              onManualConfig={() => card.setShowManualModal(true)}
              installCommand={install.command}
              installHint={install.hint}
              guideOpen={card.showInstallGuide}
              onToggleGuide={() => card.setShowInstallGuide((v) => !v)}
              guideBody={install.body}
            />
          ) : null
        }
        message={card.message}
        onApply={handleApply}
        applyDisabled={!model}
        applying={card.applying}
        onReset={card.reset}
        resetDisabled={!config.alwaysResettable && !status?.hasTokenhop}
        resetting={card.restoring}
        onManualConfig={() => card.setShowManualModal(true)}
        manualConfigs={manualConfigs}
        fileHint={fileHint}
        {...setup.scaffoldProps(fileHint)}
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
        {config.showNotes && tool.notes?.length > 0 && (
          <p className="text-xs text-muted">{tool.notes.map((n) => n.text).join(" ")}</p>
        )}
        <SetupRow label="API key">
          <ApiKeySelect
            value={setup.selectedApiKey}
            onChange={setup.onApiKeyChange}
            apiKeys={apiKeys}
            hashed={hashed}
            existingConfigured={hasCredential}
          />
          {hashed && !setup.selectedApiKey?.trim() && (
            <span className="text-[11px] text-subtle">
              Manual configuration needs a pasted key — a stored one can't be shown.
            </span>
          )}
        </SetupRow>
        <SetupRow label={config.model.label}>
          <SingleModelRow
            value={model}
            onChange={setup.setModel}
            onPick={() => card.setModalOpen(true)}
            pickDisabled={!activeProviders?.length}
            placeholder={config.model.placeholder}
          />
        </SetupRow>
        {config.renderFooter?.({ model })}
      </SetupScaffold>

      {card.modalOpen && (
        <ModelSelectModal
          isOpen={card.modalOpen}
          onClose={() => card.setModalOpen(false)}
          onSelect={(m) => {
            setup.setModel(m.value);
            card.setModalOpen(false);
          }}
          selectedModel={model}
          activeProviders={activeProviders}
          modelAliases={card.modelAliases}
          title={config.model.title}
        />
      )}
      <ManualConfigModal
        isOpen={card.showManualModal}
        onClose={() => card.setShowManualModal(false)}
        title={config.manual.title}
        configs={manualConfigs}
      />
    </>
  );
}
