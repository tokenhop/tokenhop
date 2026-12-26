import createDOMPurify from "dompurify";
import { Marked } from "marked";

const HTML_NAMESPACE = "http://www.w3.org/1999/xhtml";

/**
 * Strict HTML allowlist for remote changelog markdown.
 *
 * Intentionally excludes executable, embedded, form, media, and SVG/MathML
 * elements as well as inline styling, event-handler, DOM-clobbering, data,
 * and ARIA attributes.
 *
 * NOTE: `USE_PROFILES` is deliberately omitted because DOMPurify overwrites
 * `ALLOWED_TAGS` and `ALLOWED_ATTR` when `USE_PROFILES` is set.
 */
export const CHANGELOG_ALLOWED_TAGS = Object.freeze([
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "p",
  "br",
  "hr",
  "ul",
  "ol",
  "li",
  "blockquote",
  "pre",
  "code",
  "strong",
  "b",
  "em",
  "i",
  "del",
  "s",
  "a",
  "table",
  "thead",
  "tbody",
  "tr",
  "th",
  "td",
]);

export const CHANGELOG_ALLOWED_ATTR = Object.freeze(["href", "title"]);

// Allow only explicit http(s)://, mailto:, and in-page #fragment URLs.
// Rejects javascript:, vbscript:, data:, protocol-relative //host, same-origin
// /api/... paths, and scheme-without-slashes like https:relative.
export const CHANGELOG_ALLOWED_URI_REGEXP = /^(?:https?:\/\/|mailto:|#)/i;

export const CHANGELOG_PURIFY_CONFIG = Object.freeze({
  ALLOWED_TAGS: CHANGELOG_ALLOWED_TAGS,
  ALLOWED_ATTR: CHANGELOG_ALLOWED_ATTR,
  ALLOWED_NAMESPACES: Object.freeze([HTML_NAMESPACE]),
  ALLOW_DATA_ATTR: false,
  ALLOW_ARIA_ATTR: false,
  ALLOWED_URI_REGEXP: CHANGELOG_ALLOWED_URI_REGEXP,
});

// Dedicated Marked instance so changelog options never mutate the global singleton.
const changelogMarked = new Marked({ gfm: true, breaks: true, async: false });

/**
 * DOMPurify `afterSanitizeAttributes` hook for changelog links.
 * Runs after DOMPurify strips disallowed attributes (`target`, `rel`, unsafe `href`),
 * re-validates the raw `href` to close DOMPurify's `ATTR_WHITESPACE` stripping
 * differential (e.g. `h ttps://...` or `ht\ttps://...`), and enforces
 * `target="_blank" rel="noopener noreferrer"` on external http(s) links.
 *
 * @param {Element} node
 */
export function hardenChangelogLink(node) {
  if (!node || typeof node.tagName !== "string" || node.tagName.toUpperCase() !== "A") {
    return;
  }
  if (!node.hasAttribute("href")) return;

  const raw = node.getAttribute("href") || "";
  const href = raw.trim();
  // Reject control characters (C0/DEL) and any href that only matched DOMPurify's
  // ALLOWED_URI_REGEXP after stripping internal spaces/NBSP/tabs.
  // biome-ignore lint/suspicious/noControlCharactersInRegex: intentional defense against C0/DEL URL-parser differentials
  const hasControlChars = /[\u0000-\u001F\u007F]/.test(raw);
  if (!href || hasControlChars || !CHANGELOG_ALLOWED_URI_REGEXP.test(href)) {
    node.removeAttribute("href");
    return;
  }

  if (/^https?:\/\//i.test(href)) {
    try {
      const parsed = new URL(href);
      if ((parsed.protocol !== "http:" && parsed.protocol !== "https:") || !parsed.hostname) {
        node.removeAttribute("href");
        return;
      }
    } catch {
      node.removeAttribute("href");
      return;
    }
    if (href !== raw) {
      node.setAttribute("href", href);
    }
    node.setAttribute("target", "_blank");
    node.setAttribute("rel", "noopener noreferrer");
    return;
  }

  if (/^mailto:/i.test(href)) {
    try {
      if (new URL(href).protocol !== "mailto:") {
        node.removeAttribute("href");
        return;
      }
    } catch {
      node.removeAttribute("href");
      return;
    }
  }

  if (href !== raw) {
    node.setAttribute("href", href);
  }
}

/**
 * Build an isolated DOMPurify instance for changelog rendering so hooks never
 * leak onto the shared global DOMPurify singleton (also used by Monaco).
 *
 * @param {Window} [win]
 */
export function createChangelogPurifier(win) {
  const targetWindow = win !== undefined ? win : typeof window !== "undefined" ? window : undefined;
  const purifier = createDOMPurify(targetWindow);
  if (purifier?.isSupported && typeof purifier.addHook === "function") {
    purifier.addHook("afterSanitizeAttributes", hardenChangelogLink);
  }
  return purifier;
}

let defaultBrowserPurifier = null;

function getDefaultBrowserPurifier() {
  if (defaultBrowserPurifier?.isSupported) {
    return defaultBrowserPurifier;
  }
  const purifier = createChangelogPurifier();
  if (purifier?.isSupported) {
    defaultBrowserPurifier = purifier;
  }
  return purifier;
}

/**
 * Convert remote changelog markdown into sanitized HTML.
 * Fails closed (throws) if DOMPurify is unsupported in the current environment,
 * so unsanitized HTML can never be returned.
 *
 * @param {string} markdown
 * @param {{ purifier?: ReturnType<typeof createChangelogPurifier> }} [options]
 * @returns {string}
 */
export function renderChangelogMarkdown(markdown, options = {}) {
  const purifier = options.purifier !== undefined ? options.purifier : getDefaultBrowserPurifier();

  if (!purifier?.isSupported || typeof purifier.sanitize !== "function") {
    throw new Error("HTML sanitizer is unavailable");
  }

  const rawHtml = changelogMarked.parse(String(markdown ?? ""));
  return String(purifier.sanitize(rawHtml, CHANGELOG_PURIFY_CONFIG));
}
