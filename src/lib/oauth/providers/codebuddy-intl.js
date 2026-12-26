import { CODEBUDDY_INTL_CONFIG } from "../constants/oauth.js";
import { createCodebuddyProvider } from "./codebuddyFactory.js";

export default createCodebuddyProvider({
  config: CODEBUDDY_INTL_CONFIG,
  domain: "www.codebuddy.ai",
  label: "CodeBuddy Intl",
});
