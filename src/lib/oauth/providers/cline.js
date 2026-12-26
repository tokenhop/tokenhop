import { CLINE_CONFIG } from "../constants/oauth.js";
import { createClineProvider } from "./clineFactory.js";

export default createClineProvider({
  config: CLINE_CONFIG,
  tokenUrlField: "tokenExchangeUrl",
  label: "Cline",
});
