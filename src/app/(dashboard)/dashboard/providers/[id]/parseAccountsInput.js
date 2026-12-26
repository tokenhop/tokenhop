/**
 * Parse pasted or uploaded account JSON into an array. Accepts an array, one
 * object, `{ accounts: [...] }`, and objects that are concatenated or
 * comma-separated without the enclosing brackets.
 */
export function parseAccountsInput(rawText) {
  const trimmed = rawText.trim();
  if (!trimmed) return [];

  let parsed;
  try {
    parsed = JSON.parse(trimmed);
  } catch (initialErr) {
    // If direct parse failed, try handling concatenated or comma-separated JSON objects
    try {
      let fixed = trimmed;
      if (!fixed.startsWith("[")) {
        // Match whole strings first so a "}{" inside a value is left alone.
        fixed = fixed.replace(/"(?:\\.|[^"\\])*"|\}\s*,?\s*\{/g, (match) =>
          match.startsWith('"') ? match : "},{",
        );
        if (fixed.endsWith(",")) fixed = fixed.slice(0, -1);
        fixed = `[${fixed}]`;
      }
      parsed = JSON.parse(fixed);
    } catch {
      throw initialErr;
    }
  }

  if (Array.isArray(parsed)) {
    return parsed;
  }
  if (parsed && typeof parsed === "object") {
    if (Array.isArray(parsed.accounts)) return parsed.accounts;
    return [parsed];
  }

  throw new Error("Input must be a JSON object or array of objects");
}
