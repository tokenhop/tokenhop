import { ANTIGRAVITY_CONFIG, getOAuthClientMetadata } from "../constants/oauth.js";
import { createGoogleProvider } from "./googleFactory.js";

const antigravity = createGoogleProvider({
  config: ANTIGRAVITY_CONFIG,
  client: "antigravity",
  postExchange: async (tokens) => {
    const loadHeaders = {
      Authorization: `Bearer ${tokens.access_token}`,
      "Content-Type": "application/json",
      "User-Agent": ANTIGRAVITY_CONFIG.loadCodeAssistUserAgent,
      "x-request-source": "local",
    };
    const metadata = getOAuthClientMetadata();

    // Fetch user info
    const userInfoRes = await fetch(`${ANTIGRAVITY_CONFIG.userInfoUrl}?alt=json`, {
      headers: {
        Authorization: `Bearer ${tokens.access_token}`,
        "x-request-source": "local",
      },
    });
    const userInfo = userInfoRes.ok ? await userInfoRes.json() : {};

    // Load Code Assist to get project ID and tier
    let projectId = "";
    // Tier reported to callers. Only set when the provider returned an
    // explicit default tier; callers persist planTier only when non-null.
    // Onboarding below keeps its own "legacy-tier" fallback.
    let detectedTierId = null;
    try {
      const loadRes = await fetch(ANTIGRAVITY_CONFIG.loadCodeAssistEndpoint, {
        method: "POST",
        headers: loadHeaders,
        body: JSON.stringify({ metadata }),
      });
      if (loadRes.ok) {
        const data = await loadRes.json();
        projectId = data.cloudaicompanionProject?.id || data.cloudaicompanionProject || "";
        detectedTierId = data.paidTier?.id?.trim?.() || data.currentTier?.id?.trim?.() || null;
        if (!detectedTierId && Array.isArray(data.allowedTiers)) {
          for (const t of data.allowedTiers) {
            if (t.isDefault && t.id) {
              detectedTierId = t.id.trim();
              break;
            }
          }
        }
      }
    } catch (e) {
      console.log("Failed to load code assist:", e);
    }

    // Fire-and-forget onboarding — does not block DB save
    if (projectId) {
      const doOnboard = async () => {
        for (let i = 0; i < 10; i++) {
          try {
            const onboardRes = await fetch(ANTIGRAVITY_CONFIG.onboardUserEndpoint, {
              method: "POST",
              headers: loadHeaders,
              body: JSON.stringify({ tierId: detectedTierId || "legacy-tier", metadata }),
            });
            if (onboardRes.ok) {
              const result = await onboardRes.json();
              if (result.done === true) break;
            }
          } catch {
            break;
          }
          await new Promise((resolve) => setTimeout(resolve, 5000));
        }
      };
      doOnboard().catch(() => {});
    }

    return { userInfo, projectId, tierId: detectedTierId };
  },
});

export default antigravity;
