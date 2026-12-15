use crate::{
    constants::{BPS_DENOMINATOR, MAX_PROTOCOLS},
    error::GripMintError,
    instructions::initialize_vault::VaultRules,
};
use anchor_lang::prelude::*;

/// Hard upper bound on a single cooldown so an owner cannot accidentally lock a
/// strategy forever (7 days).
pub const MAX_COOLDOWN_SECS: i64 = 7 * 24 * 60 * 60;
/// A delegated session with no explicit expiry gets this bounded default (7 days).
pub const DEFAULT_SESSION_TTL_SECS: i64 = 7 * 24 * 60 * 60;
/// Hard ceiling for delegated sessions (30 days).
pub const MAX_SESSION_TTL_SECS: i64 = 30 * 24 * 60 * 60;
/// Tightest useful oracle freshness ceiling accepted at config time.
pub const MAX_ORACLE_AGE_SEC: u32 = 60;
/// Tightest useful confidence ceiling accepted at config time (2%).
pub const MAX_CONF_BPS: u16 = 200;

/// Validate every rule bundle at both initialization and update time. This
/// prevents a vault from being created with permissive/empty/overflowing rules
/// that would silently disable the on-chain guardrails.
pub fn validate_rules(rules: &VaultRules) -> Result<()> {
    require!(
        rules.daily_loss_bps <= BPS_DENOMINATOR,
        GripMintError::InvalidRule
    );
    require!(
        rules.max_position_bps > 0 && rules.max_position_bps <= BPS_DENOMINATOR,
        GripMintError::InvalidRule
    );
    require!(
        rules.cooldown_secs >= 0 && rules.cooldown_secs <= MAX_COOLDOWN_SECS,
        GripMintError::InvalidRule
    );
    require!(
        !rules.allowed_programs.is_empty() && rules.allowed_programs.len() <= MAX_PROTOCOLS,
        GripMintError::InvalidRule
    );
    for (i, program) in rules.allowed_programs.iter().enumerate() {
        // Note: the System program ID is the all-zero Pubkey, so a default-value
        // check would wrongly reject a legitimate whitelist entry.
        for other in rules.allowed_programs.iter().skip(i + 1) {
            require!(program != other, GripMintError::InvalidRule);
        }
    }
    Ok(())
}

/// Resolve the effective session expiry. A zero request becomes a bounded
/// default, and every expiry must be in the future and no further than the
/// maximum TTL.
pub fn effective_session_expiry(now: i64, requested: i64) -> Result<i64> {
    let expiry = if requested == 0 {
        now.checked_add(DEFAULT_SESSION_TTL_SECS)
            .ok_or(GripMintError::InvalidSessionExpiry)?
    } else {
        requested
    };
    let max_expiry = now
        .checked_add(MAX_SESSION_TTL_SECS)
        .ok_or(GripMintError::InvalidSessionExpiry)?;
    require!(
        expiry > now && expiry <= max_expiry,
        GripMintError::InvalidSessionExpiry
    );
    Ok(expiry)
}

/// A transfer must present the most recent approved decision hash. The hash is
/// consumed by the transfer so an identical replay cannot execute twice.
pub fn validate_decision_for_transfer(
    stored: &[u8; 32],
    provided: &[u8; 32],
    pending: bool,
) -> Result<()> {
    require!(*provided != [0u8; 32], GripMintError::MissingDecisionHash);
    require!(
        pending && *stored != [0u8; 32] && stored == provided,
        GripMintError::DecisionNotApproved
    );
    Ok(())
}

/// The session key may only move funds back to the owner or between the vault's
/// own configured token accounts. This blocks a compromised session key from
/// draining the vault to an attacker-controlled token account.
pub fn destination_allowed(
    vault_owner: Pubkey,
    destination_owner: Pubkey,
    destination_key: Pubkey,
    usdc_account: Pubkey,
    wsol_account: Pubkey,
) -> bool {
    destination_owner == vault_owner
        || destination_key == usdc_account
        || destination_key == wsol_account
}
