"use client";

import { useEffect, useState } from "react";
import { GITHUB_CONFIG } from "@/shared/constants/appConfig";
import { renderChangelogMarkdown } from "@/shared/utils/changelog";
import Modal from "./Modal";
import { LoadingState } from "./StateViews";

/**
 * Project change log rendered from the configured markdown URL. Fetched on
 * first open, sanitized with DOMPurify, and cached for the component lifetime.
 *
 * @param {object} props
 * @param {boolean} props.isOpen
 * @param {() => void} props.onClose
 */
export default function ChangelogModal({ isOpen, onClose }) {
  const [html, setHtml] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!isOpen || html) return;
    const controller = new AbortController();
    setLoading(true);
    setError("");
    fetch(GITHUB_CONFIG.changelogUrl, { signal: controller.signal })
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.text();
      })
      .then((md) => {
        if (controller.signal.aborted) return;
        setHtml(renderChangelogMarkdown(md));
        setLoading(false);
      })
      .catch((err) => {
        if (controller.signal.aborted || err?.name === "AbortError") return;
        setError(err?.message || "Failed to load");
        setLoading(false);
      });
    return () => controller.abort();
  }, [isOpen, html]);

  return (
    <Modal isOpen={isOpen} onClose={onClose} title="Change log" size="full">
      <div aria-live="polite">
        {loading && <LoadingState lines={6} label="Loading changelog" className="py-4" />}
        {error && (
          <p role="alert" className="py-4 text-err">
            Failed to load changelog: {error}
          </p>
        )}
      </div>
      {!loading && !error && html && (
        <div
          className="changelog-body text-text"
          // biome-ignore lint/security/noDangerouslySetInnerHtml: sanitized by DOMPurify with strict tag/attribute/URI allowlist in renderChangelogMarkdown
          dangerouslySetInnerHTML={{ __html: html }}
        />
      )}
    </Modal>
  );
}
