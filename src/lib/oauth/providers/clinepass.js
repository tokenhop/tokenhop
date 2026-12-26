import { CLINEPASS_CONFIG } from "../constants/oauth.js";
import { createClineProvider } from "./clineFactory.js";

export default createClineProvider({
  config: CLINEPASS_CONFIG,
  tokenUrlField: "tokenUrl",
  label: "ClinePass",
});
