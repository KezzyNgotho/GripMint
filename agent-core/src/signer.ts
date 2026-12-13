import fs from "node:fs";
import { createKeyPairSignerFromBytes } from "@solana/kit";
import { config } from "./config.js";

export type SignerMode = "none" | "session-keypair-file";

export function getSignerMode(): { mode: SignerMode; detail: string; hasOwner: boolean } {
  const hasOwner = !!(config.ownerKeypairPath && fs.existsSync(config.ownerKeypairPath));
  if (config.sessionKeypairPath && fs.existsSync(config.sessionKeypairPath)) {
    return { mode: "session-keypair-file", detail: "SESSION_KEYPAIR_PATH configured (local file; signs only after explicit approval + ALLOW_SEND)", hasOwner };
  }
  return { mode: "none", detail: "No session signer configured. Build/simulate only; use wallet signing or configure SESSION_KEYPAIR_PATH.", hasOwner };
}

export function loadKeypairBytes(path: string): Uint8Array | null {
  if (!path || !fs.existsSync(path)) return null;
  const raw = JSON.parse(fs.readFileSync(path, "utf8"));
  return Uint8Array.from(raw);
}

export async function getKeypairSignerFromPath(path: string) {
  const bytes = loadKeypairBytes(path);
  if (!bytes) throw new Error(`Keypair file not found: ${path}`);
  return await createKeyPairSignerFromBytes(bytes);
}

