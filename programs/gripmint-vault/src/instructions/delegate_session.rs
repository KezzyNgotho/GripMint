use crate::{constants::*, error::GripMintError, state::Vault, validation::effective_session_expiry};
use anchor_lang::prelude::*;

#[derive(Accounts)]
pub struct DelegateSession<'info> {
    pub owner: Signer<'info>,
    #[account(mut, seeds = [VAULT_SEED, owner.key().as_ref()], bump = vault.bump, has_one = owner)]
    pub vault: Account<'info, Vault>,
}

pub fn handle_delegate_session(
    ctx: Context<DelegateSession>,
    session_key: Pubkey,
    expires_at: i64,
    can_rebalance: bool,
) -> Result<()> {
    require!(
        session_key != Pubkey::default(),
        GripMintError::InvalidSessionKey
    );
    let now = Clock::get()?.unix_timestamp;
    let effective_expiry = effective_session_expiry(now, expires_at)?;

    let v = &mut ctx.accounts.vault;
    v.session_key = session_key;
    v.session_expires_at = effective_expiry;
    v.session_active = true;
    v.session_can_rebalance = can_rebalance;

    emit!(SessionDelegated {
        vault: v.key(),
        owner: v.owner,
        session_key,
        expires_at: effective_expiry,
        can_rebalance,
        ts: now,
    });
    Ok(())
}

#[event]
pub struct SessionDelegated {
    pub vault: Pubkey,
    pub owner: Pubkey,
    pub session_key: Pubkey,
    pub expires_at: i64,
    pub can_rebalance: bool,
    pub ts: i64,
}
