export type Cluster = "devnet" | "mainnet-beta";

export const config = {
  cluster: (process.env.SOLANA_CLUSTER as Cluster) || "devnet",
  rpcUrl: process.env.SOLANA_RPC_URL || (process.env.SOLANA_CLUSTER === "mainnet-beta" ? "https://api.mainnet-beta.solana.com" : "https://api.devnet.solana.com"),
  jupiterBaseUrl: process.env.JUPITER_BASE_URL || "https://api.jup.ag/swap/v1",
  allowSend: process.env.ALLOW_SEND === "true",
  sessionKeypairPath: process.env.SESSION_KEYPAIR_PATH || "", // optional; never required
  ownerKeypairPath: process.env.OWNER_KEYPAIR_PATH || "", // optional local devnet owner key for E2E
  koraRpcUrl: process.env.KORA_RPC_URL || "", // optional fee sponsorship
  programId: process.env.GRIPMINT_PROGRAM_ID || "AnmERdRwktajhvp6fRcqwg1nBFbdGsJug3o3fcBQ8Unv",
};

export function assertSendAllowed(confirm: string) {
  if (confirm !== "I_APPROVE_SEND") throw new Error("explicit confirm=I_APPROVE_SEND required");
  if (!config.allowSend) throw new Error("send blocked: ALLOW_SEND=true required after explicit approval");
}
