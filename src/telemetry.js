import crypto from "node:crypto";

const PRICING_PER_1M = {
  "gpt-4o-mini": { input: 0.15, output: 0.60 },
  "gpt-4o": { input: 2.50, output: 10.00 },
  "claude-3-5-sonnet": { input: 3.00, output: 15.00 },
  "gemini-2.5-flash": { input: 0.15, output: 0.60 },
  "llama3.2": { input: 0.0, output: 0.0 }
};

export function hashKey(payload) {
  return crypto.createHash("sha256").update(JSON.stringify(payload)).digest("hex");
}

export function estimateTokensFromText(text = "") {
  return Math.ceil(String(text).length / 4);
}

export function calcCostUsd(model = "", promptTokens = 0, completionTokens = 0) {
  const matched = Object.keys(PRICING_PER_1M).find((k) => model.toLowerCase().includes(k));
  if (!matched) return 0;
  const rate = PRICING_PER_1M[matched];
  return Number(
    ((promptTokens / 1_000_000) * rate.input + (completionTokens / 1_000_000) * rate.output).toFixed(6)
  );
}

export function trimText(text = "", maxChars = 3200) {
  const str = String(text);
  if (str.length <= maxChars) return str;
  const half = Math.floor(maxChars / 2) - 24;
  return `${str.slice(0, half)}\n\n... [RECORTADO ${str.length - maxChars} CHARS] ...\n\n${str.slice(-half)}`;
}