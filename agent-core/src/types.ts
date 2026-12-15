export type Cluster = "devnet" | "mainnet-beta" | "localnet";

export type VaultRules = {
  dailyLossBps: number;
  maxPositionBps: number;
  cooldownSecs: number;
  allowedPrograms: string[];
};

export type Intent = {
  userId: string;
  text: string;
  cluster?: Cluster;
};

export type ActionPlan = {
  skill: "safe-usdc-yield" | "crash-shield" | "smart-dca" | "wealth-guide" | "explain-only";
  summary: string;
  targetProgram?: string;
  amountUsd?: number;
  requiresApproval: true;
  checks: string[];
};
