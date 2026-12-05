"use client";

import { ACTIVE } from "@/shared/brand";
import Button from "./Button";
import CopyField from "./CopyField";
import Input from "./Input";
import { Spinner } from "./Loading";

/**
 * Zed's loopback proxy offers a manual callback URL when the browser
 * cannot reach the gateway host.
 */
export default function ProxyOAuthPanel({
  step,
  authUrl,
  callbackUrl,
  onCallbackUrlChange,
  onSubmit,
  onCancel,
}) {
  return (
    <>
      {step === "waiting" ? (
        <div
          role="status"
          className="flex items-center gap-2 rounded-xl border border-line bg-sky-bg px-3 py-2 text-sm text-text"
        >
          <Spinner size="sm" className="text-sky" />
          Waiting for browser authorization…
        </div>
      ) : (
        <p className="text-sm text-muted">
          Popup was blocked. Open the sign-in URL below in your browser.
        </p>
      )}

      <div className="flex items-center gap-3 py-1">
        <div className="h-px flex-1 bg-line" />
        <span className="text-xs uppercase tracking-wider text-muted">
          Or paste callback URL manually
        </span>
        <div className="h-px flex-1 bg-line" />
      </div>

      <div className="space-y-4">
        <div className="space-y-2">
          <p className="text-sm font-medium">Step 1: Open this sign-in URL in your browser</p>
          <CopyField value={authUrl || ""} label="Copy sign-in URL" />
        </div>
        <Input
          label="Step 2: Paste the callback URL here"
          hint={`After signing in, the browser is sent to a http://127.0.0.1:… address. If that page does not load (for example when ${ACTIVE.slug} runs in Docker or on another machine), copy the full URL from the address bar and paste it here.`}
          value={callbackUrl}
          onChange={(e) => onCallbackUrlChange(e.target.value)}
          placeholder="http://127.0.0.1:.../?user_id=...&access_token=..."
          inputClassName="font-mono text-xs"
        />
      </div>

      <div className="flex gap-2">
        <Button onClick={onSubmit} fullWidth disabled={!callbackUrl.trim()}>
          Connect
        </Button>
        <Button onClick={onCancel} variant="ghost" fullWidth>
          Cancel
        </Button>
      </div>
    </>
  );
}
