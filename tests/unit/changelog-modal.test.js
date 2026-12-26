// YAN-3649: ChangelogModal must sanitize remote markdown HTML with DOMPurify before injection.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { marked } from "marked";
import { describe, expect, it, vi } from "vitest";
import {
  CHANGELOG_ALLOWED_ATTR,
  CHANGELOG_ALLOWED_TAGS,
  CHANGELOG_ALLOWED_URI_REGEXP,
  CHANGELOG_PURIFY_CONFIG,
  createChangelogPurifier,
  hardenChangelogLink,
  renderChangelogMarkdown,
} from "@/shared/utils/changelog";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

function createMockElement(tagName, initialAttrs = {}) {
  const attrs = new Map(Object.entries(initialAttrs));
  return {
    tagName,
    hasAttribute: (name) => attrs.has(name),
    getAttribute: (name) => (attrs.has(name) ? attrs.get(name) : null),
    setAttribute: (name, value) => attrs.set(name, String(value)),
    removeAttribute: (name) => attrs.delete(name),
    attrs,
  };
}

describe("changelog markdown sanitization (YAN-3649)", () => {
  it("fails closed when DOMPurify is unsupported (Node/SSR environment)", () => {
    expect(() => renderChangelogMarkdown("# Release\n\n<script>alert(1)</script>")).toThrow(
      /sanitizer is unavailable/i,
    );

    const unsupportedSanitize = vi.fn(() => "<script>alert(1)</script>");
    expect(() =>
      renderChangelogMarkdown("# Release", {
        purifier: { isSupported: false, sanitize: unsupportedSanitize },
      }),
    ).toThrow(/sanitizer is unavailable/i);
    expect(unsupportedSanitize).not.toHaveBeenCalled();
  });

  it("parses GFM markdown with breaks without mutating global marked defaults and passes strict config to DOMPurify", () => {
    const originalGfm = marked.defaults.gfm;
    const originalBreaks = marked.defaults.breaks;

    const sanitize = vi.fn((html, cfg) => `SANITIZED:${html}:${cfg.ALLOWED_TAGS.length}`);
    const out = renderChangelogMarkdown("# v1.2.0\n\nLine one\nLine two\n\n- `code`", {
      purifier: { isSupported: true, sanitize },
    });

    expect(marked.defaults.gfm).toBe(originalGfm);
    expect(marked.defaults.breaks).toBe(originalBreaks);
    expect(sanitize).toHaveBeenCalledTimes(1);
    const [rawHtml, passedConfig] = sanitize.mock.calls[0];
    expect(rawHtml).toContain("<h1>v1.2.0</h1>");
    expect(rawHtml).toContain("<br>");
    expect(rawHtml).toContain("<code>code</code>");
    expect(passedConfig).toBe(CHANGELOG_PURIFY_CONFIG);
    expect(out).toBe(`SANITIZED:${rawHtml}:${CHANGELOG_ALLOWED_TAGS.length}`);
  });

  it("enforces strict DOMPurify allowlist config without USE_PROFILES override", () => {
    // DOMPurify overwrites ALLOWED_TAGS and ALLOWED_ATTR whenever USE_PROFILES is set.
    expect("USE_PROFILES" in CHANGELOG_PURIFY_CONFIG).toBe(false);
    expect(CHANGELOG_PURIFY_CONFIG.ALLOWED_NAMESPACES).toEqual(["http://www.w3.org/1999/xhtml"]);
    expect(CHANGELOG_PURIFY_CONFIG.ALLOW_DATA_ATTR).toBe(false);
    expect(CHANGELOG_PURIFY_CONFIG.ALLOW_ARIA_ATTR).toBe(false);

    for (const tag of ["h1", "h2", "h3", "p", "ul", "ol", "li", "code", "pre", "a", "table"]) {
      expect(CHANGELOG_ALLOWED_TAGS).toContain(tag);
    }
    for (const forbidden of [
      "script",
      "iframe",
      "object",
      "embed",
      "svg",
      "math",
      "style",
      "form",
      "input",
      "button",
      "img",
      "video",
      "audio",
      "meta",
      "link",
      "base",
      "template",
      "div",
      "span",
    ]) {
      expect(CHANGELOG_ALLOWED_TAGS).not.toContain(forbidden);
    }

    expect(CHANGELOG_ALLOWED_ATTR).toEqual(["href", "title"]);
  });

  it("allows only http(s)://, mailto:, and #fragment URIs", () => {
    for (const safe of [
      "https://github.com/tokenhop/tokenhop",
      "HTTP://example.com/path",
      "mailto:security@example.com",
      "#v1-2-0",
    ]) {
      expect(CHANGELOG_ALLOWED_URI_REGEXP.test(safe), safe).toBe(true);
    }

    for (const unsafe of [
      "javascript:alert(1)",
      "JAVASCRIPT:alert(1)",
      "vbscript:msgbox(1)",
      "data:text/html,<script>alert(1)</script>",
      "//evil.example/phish",
      "/api/auth/logout",
      "https:relative-path",
      "http:relative-path",
      "UPGRADING.md",
      "file:///etc/passwd",
    ]) {
      expect(CHANGELOG_ALLOWED_URI_REGEXP.test(unsafe), unsafe).toBe(false);
    }
  });

  it("hardens external http(s) links and strips empty hrefs in afterSanitizeAttributes hook", () => {
    const ext = createMockElement("A", { href: "https://github.com/tokenhop/tokenhop" });
    hardenChangelogLink(ext);
    expect(ext.getAttribute("target")).toBe("_blank");
    expect(ext.getAttribute("rel")).toBe("noopener noreferrer");

    const upperHttp = createMockElement("a", { href: "  HTTP://example.com  " });
    hardenChangelogLink(upperHttp);
    expect(upperHttp.getAttribute("href")).toBe("HTTP://example.com");
    expect(upperHttp.getAttribute("target")).toBe("_blank");
    expect(upperHttp.getAttribute("rel")).toBe("noopener noreferrer");

    const mailto = createMockElement("A", { href: "mailto:hi@example.com" });
    hardenChangelogLink(mailto);
    expect(mailto.getAttribute("href")).toBe("mailto:hi@example.com");
    expect(mailto.hasAttribute("target")).toBe(false);
    expect(mailto.hasAttribute("rel")).toBe(false);

    const anchor = createMockElement("A", { href: "#v120" });
    hardenChangelogLink(anchor);
    expect(anchor.getAttribute("href")).toBe("#v120");
    expect(anchor.hasAttribute("target")).toBe(false);
    expect(anchor.hasAttribute("rel")).toBe(false);

    for (const obfuscated of [
      "   ",
      "h ttps://../../api/auth/logout",
      "h\u00A0ttps://../../api/auth/logout",
      "ht\ttps://evil.example/phish",
      "\u0001https://evil.example/phish",
      "https://evil.example/\npath",
      "https://",
      "http://[bad-host",
    ]) {
      const bad = createMockElement("A", { href: obfuscated });
      hardenChangelogLink(bad);
      expect(bad.hasAttribute("href"), JSON.stringify(obfuscated)).toBe(false);
      expect(bad.hasAttribute("target"), JSON.stringify(obfuscated)).toBe(false);
    }

    const heading = createMockElement("H1", { href: "https://example.com" });
    hardenChangelogLink(heading);
    expect(heading.hasAttribute("target")).toBe(false);
  });

  it("returns an unsupported purifier without throwing when created without a DOM window", () => {
    const purifier = createChangelogPurifier(undefined);
    expect(purifier.isSupported).toBe(false);
  });

  it("wires ChangelogModal through renderChangelogMarkdown and declares dompurify directly", () => {
    const modalSource = fs.readFileSync(
      path.join(ROOT, "src/shared/components/ChangelogModal.js"),
      "utf8",
    );
    expect(modalSource).toContain("renderChangelogMarkdown");
    expect(modalSource).not.toContain("marked.parse");
    expect(modalSource).not.toContain("marked.setOptions");

    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
    expect(pkg.dependencies.dompurify).toBeTruthy();
  });
});
