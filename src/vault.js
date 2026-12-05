import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { getDataDir } from "./platform.js";

function getVaultSecret() {
  if (process.env.AGENTFLOW_VAULT_KEY) {
    return process.env.AGENTFLOW_VAULT_KEY;
  }

  const keyFile = path.join(getDataDir(), ".vault.key");
  if (fs.existsSync(keyFile)) {
    return fs.readFileSync(keyFile, "utf8").trim();
  }

  const generated = crypto.randomBytes(32).toString("hex");
  fs.writeFileSync(keyFile, generated, { encoding: "utf8", mode: 0o600 });
  return generated;
}

function deriveAesKey(secret) {
  return crypto.scryptSync(secret, "agentflow-vault-salt-v1", 32);
}

export function encryptSecret(plainText) {
  const secret = getVaultSecret();
  const key = deriveAesKey(secret);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);

  const encrypted = Buffer.concat([cipher.update(String(plainText), "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();

  return JSON.stringify({
    v: 1,
    iv: iv.toString("base64"),
    tag: tag.toString("base64"),
    data: encrypted.toString("base64")
  });
}

export function decryptSecret(payloadStr) {
  if (!payloadStr) return "";
  const parsed = JSON.parse(payloadStr);
  if (parsed.v !== 1) throw new Error("Versión de cifrado no soportada.");

  const secret = getVaultSecret();
  const key = deriveAesKey(secret);
  const iv = Buffer.from(parsed.iv, "base64");
  const tag = Buffer.from(parsed.tag, "base64");
  const data = Buffer.from(parsed.data, "base64");

  const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(tag);

  return Buffer.concat([decipher.update(data), decipher.final()]).toString("utf8");
}

export function maskApiKey(keyStr = "") {
  const clean = String(keyStr).trim();
  if (!clean) return "";
  if (clean.length <= 8) return "••••••••";
  return `${clean.slice(0, 4)}••••${clean.slice(-4)}`;
}