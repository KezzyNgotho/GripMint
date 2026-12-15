import dotenv from "dotenv";
import path from "node:path";
import { fileURLToPath } from "node:url";

dotenv.config({ path: path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../.env") });
dotenv.config();

export type Cluster = "devnet" | "mainnet-beta";

export const config = {
  cluster: (process.env.SOLANA_CLUSTER as Cluster) || "devnet",
  rpcUrl: process.env.SOLANA_RPC_URL || (process.env.SOLANA_CLUSTER === "mainnet-beta" ? "https://api.mainnet-beta.solana.com" : "https://api.devnet.solana.com"),
  jupiterBaseUrl: process.env.JUPITER_BASE_URL || "https://api.jup.ag/swap/v1",
  allowSend: process.env.ALLOW_SEND === "true",
  sessionKeypairPath: process.env.SESSION_KEYPAIR_PATH || "", // optional; never required
  ownerKeypairPath: process.env.OWNER_KEYPAIR_PATH || "", // optional local devnet owner key for E2E
  koraRpcUrl: process.env.KORA_RPC_URL || "", // optional fee sponsorship
  publicBaseUrl: process.env.PUBLIC_BASE_URL || "", // for shareable proof links
  autoExecuteMint: process.env.AUTO_EXECUTE_MINT === "true",
  programId: process.env.GRIPMINT_PROGRAM_ID || "AnmERdRwktajhvp6fRcqwg1nBFbdGsJug3o3fcBQ8Unv",
  // Pyth Hermes: signed price updates for execute_strategy_v2 (hermes.pyth.network
  // returns 401 without an API key). Set HERMES_API_KEY to a key from the Pyth
  // portal; HERMES_URL may point at an alternative provider.
  hermesUrl: process.env.HERMES_URL || "https://hermes.pyth.network",
  hermesApiKey: process.env.HERMES_API_KEY || "",
  // Pyth Solana receiver program (posts PriceUpdateV2 accounts).
  pythReceiverProgramId: process.env.PYTH_RECEIVER_PROGRAM_ID || "rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ",
  solUsdFeedId: process.env.SOL_USD_FEED_ID || "0xef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d",
};

export function assertSendAllowed(confirm: string) {
  if (confirm !== "I_APPROVE_SEND") throw new Error("explicit confirm=I_APPROVE_SEND required");
  if (!config.allowSend) throw new Error("send blocked: ALLOW_SEND=true required after explicit approval");
}
