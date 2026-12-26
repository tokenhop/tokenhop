import { CODEBUDDY_CONFIG } from "../constants/oauth.js";
import { createCodebuddyProvider } from "./codebuddyFactory.js";

export default createCodebuddyProvider({
  config: CODEBUDDY_CONFIG,
  domain: "copilot.tencent.com",
  label: "CodeBuddy",
});
