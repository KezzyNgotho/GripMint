use anchor_lang::prelude::*;

#[constant]
pub const VAULT_SEED: &[u8] = b"vault";
#[constant]
pub const VAULT_AUTH_SEED: &[u8] = b"vault-auth";

pub const BPS_DENOMINATOR: u16 = 10_000;
pub const MAX_PROTOCOLS: usize = 8;
