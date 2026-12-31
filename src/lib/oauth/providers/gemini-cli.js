import { GEMINI_CONFIG, getOAuthClientMetadata } from "../constants/oauth.js";
import { createGoogleProvider } from "./googleFactory.js";

const geminiCli = createGoogleProvider({
  config: GEMINI_CONFIG,
  client: "gemini",
  postExchange: async (tokens) => {
    // Fetch user info
    const userInfoRes = await fetch(`${GEMINI_CONFIG.userInfoUrl}?alt=json`, {
      headers: { Authorization: `Bearer ${tokens.access_token}` },
    });
    const userInfo = userInfoRes.ok ? await userInfoRes.json() : {};

    // Fetch project ID
    let projectId = "";
    let tierId = null;
    try {
      const projectRes = await fetch(
        "https://cloudcode-pa.googleapis.com/v1internal:loadCodeAssist",
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${tokens.access_token}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            metadata: getOAuthClientMetadata(),
            mode: 1,
          }),
        },
      );
      if (projectRes.ok) {
        const data = await projectRes.json();
        projectId = data.cloudaicompanionProject?.id || data.cloudaicompanionProject || "";
        tierId = data.currentTier?.id || data.currentTier?.name || null;
      }
    } catch (e) {
      console.log("Failed to fetch project ID:", e);
    }

    return { userInfo, projectId, tierId };
  },
});

export default geminiCli;
