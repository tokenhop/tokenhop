import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createSsr } from "../helpers/renderSsr.js";

// YAN-3926: callers passed props the shared components did not accept, so the
// Skills error explanation and the status-pill tooltips never rendered.

const DASHBOARD = "/src/app/(dashboard)/dashboard";

describe("text passed to shared components renders", () => {
  let ssr;
  beforeAll(async () => {
    ssr = await createSsr();
  });
  afterAll(async () => {
    await ssr.close();
  });

  it("StatusPill forwards title, and omits the attribute without one", async () => {
    const { default: StatusPill } = await ssr.load("/src/shared/components/StatusPill.js");
    expect(renderToStaticMarkup(createElement(StatusPill, { title: "Why" }, "Label"))).toContain(
      'title="Why"',
    );
    expect(renderToStaticMarkup(createElement(StatusPill, null, "Label"))).not.toContain("title=");
  });

  it("OwnerBadge shows the creator tooltip", async () => {
    const { default: OwnerBadge } = await ssr.load(
      `${DASHBOARD}/providers/components/OwnerBadge.js`,
    );
    expect(renderToStaticMarkup(createElement(OwnerBadge, { name: "Ada" }))).toContain(
      'title="Created by Ada"',
    );
  });

  it("the legacy key badge shows the rotate tooltip", async () => {
    const { KeyName } = await ssr.load(`${DASHBOARD}/endpoint/components/ApiKeyDetails.js`);
    const apiKey = { id: "k1", name: "Old key", legacy: true };
    expect(renderToStaticMarkup(createElement(KeyName, { apiKey }))).toContain(
      'title="Rotate recommended"',
    );
  });

  it("the Skills load error explains what to do", async () => {
    const { SkillsLoadError } = await ssr.load(`${DASHBOARD}/skills/SkillsPageClient.js`);
    const html = renderToStaticMarkup(createElement(SkillsLoadError));
    expect(html).toContain("Could not load skills");
    expect(html).toContain("The local origin is unavailable. Reload the page to try again.");
  });
});
