use anchor_lang::prelude::*;
use crate::{constants::*, state::Vault};

#[derive(Accounts)]
pub struct DelegateSession<'info> {
    pub owner: Signer<'info>,
    #[account(mut, seeds = [VAULT_SEED, owner.key().as_ref()], bump = vault.bump, has_one = owner)]
    pub vault: Account<'info, Vault>,
}

pub fn handle_delegate_session(ctx: Context<DelegateSession>, session_key: Pubkey, expires_at: i64, can_rebalance: bool) -> Result<()> {
    let v = &mut ctx.accounts.vault;
    v.session_key = session_key;
    v.session_expires_at = expires_at;
    v.session_active = true;
    v.session_can_rebalance = can_rebalance;
    Ok(())
}
