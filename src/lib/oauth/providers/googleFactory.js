import { assertOAuthClient } from "open-sse/providers/shared.js";

/**
 * Shared Google OAuth flow (Antigravity, Gemini CLI).
 * @param {object} options
 * @param {object} options.config - provider OAuth config
 * @param {string} options.client - OAuth client name for assertOAuthClient
 * @param {Function} options.postExchange - loads user info, project and tier
 */
export function createGoogleProvider({ config, client, postExchange }) {
  return {
    config,
    // Runs before both buildAuthUrl and exchangeToken (see providers/index.js).
    prepareConfig: (config) => {
      assertOAuthClient(config, client);
      return config;
    },
    flowType: "authorization_code",
    buildAuthUrl: (config, redirectUri, state) => {
      const params = new URLSearchParams({
        client_id: config.clientId,
        response_type: "code",
        redirect_uri: redirectUri,
        scope: config.scopes.join(" "),
        state: state,
        access_type: "offline",
        prompt: "consent",
      });
      return `${config.authorizeUrl}?${params.toString()}`;
    },
    exchangeToken: async (config, code, redirectUri) => {
      const response = await fetch(config.tokenUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          Accept: "application/json",
        },
        body: new URLSearchParams({
          grant_type: "authorization_code",
          client_id: config.clientId,
          client_secret: config.clientSecret,
          code: code,
          redirect_uri: redirectUri,
        }),
      });

      if (!response.ok) {
        const error = await response.text();
        throw new Error(`Token exchange failed: ${error}`);
      }

      return await response.json();
    },
    postExchange,
    mapTokens: (tokens, extra) => {
      const planTier =
        typeof extra?.tierId === "string" ? extra.tierId.trim().toLowerCase().slice(0, 64) : "";
      return {
        accessToken: tokens.access_token,
        refreshToken: tokens.refresh_token,
        expiresIn: tokens.expires_in,
        scope: tokens.scope,
        email: extra?.userInfo?.email,
        projectId: extra?.projectId,
        ...(planTier ? { providerSpecificData: { planTier } } : {}),
      };
    },
  };
}
