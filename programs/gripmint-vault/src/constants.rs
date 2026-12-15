use anchor_lang::prelude::*;

#[constant]
pub const VAULT_SEED: &[u8] = b"vault";
#[constant]
pub const VAULT_AUTH_SEED: &[u8] = b"vault-auth";

pub const BPS_DENOMINATOR: u16 = 10_000;
pub const MAX_PROTOCOLS: usize = 8;

pub const ASSET_SEED: &[u8] = b"vault-assets";

/// Upper bound on CPI instruction data forwarded to a strategy target.
pub const MAX_CPI_DATA_LEN: usize = 1024;
/// Upper bound on accounts forwarded to a strategy target CPI.
pub const MAX_CPI_ACCOUNTS: usize = 32;

/// Kill switch for the legacy caller-supplied-equity `execute_strategy` path.
/// `false` in every production build (default features). Test builds enable the
/// `legacy-execute` feature so the legacy guardrail suite can still run.
pub const LEGACY_EXECUTE_ENABLED: bool = cfg!(feature = "legacy-execute");
