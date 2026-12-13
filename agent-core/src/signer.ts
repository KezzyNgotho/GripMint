import fs from "node:fs";
import { config } from "./config.js";

export type SignerMode = "none" | "session-keypair-file";

export function getSignerMode(): { mode: SignerMode; detail: string } {
  if (config.sessionKeypairPath && fs.existsSync(config.sessionKeypairPath)) {
    return { mode: "session-keypair-file", detail: "SESSION_KEYPAIR_PATH configured (local file; will sign only after explicit approval + ALLOW_SEND)" };
  }
  return { mode: "none", detail: "No signer configured. Build/simulate only; use wallet signing or configure SESSION_KEYPAIR_PATH for server-side session-key signing." };
}

// Intentionally does not load or return secret key material unless explicitly used by a send flow.
export function loadSessionKeypairBytes(): Uint8Array | null {
  if (!config.sessionKeypairPath || !fs.existsSync(config.sessionKeypairPath)) return null;
  const raw = JSON.parse(fs.readFileSync(config.sessionKeypairPath, "utf8"));
  return Uint8Array.from(raw);
}
