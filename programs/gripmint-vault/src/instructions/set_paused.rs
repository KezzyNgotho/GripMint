use crate::{constants::*, state::Vault};
use anchor_lang::prelude::*;

#[derive(Accounts)]
pub struct SetPaused<'info> {
    pub owner: Signer<'info>,
    #[account(mut, seeds = [VAULT_SEED, owner.key().as_ref()], bump = vault.bump, has_one = owner)]
    pub vault: Account<'info, Vault>,
}

pub fn handle_set_paused(ctx: Context<SetPaused>, paused: bool) -> Result<()> {
    let v = &mut ctx.accounts.vault;
    v.paused = paused;
    emit!(VaultPauseChanged {
        vault: v.key(),
        owner: v.owner,
        paused,
        ts: Clock::get()?.unix_timestamp
    });
    Ok(())
}

#[event]
pub struct VaultPauseChanged {
    pub vault: Pubkey,
    pub owner: Pubkey,
    pub paused: bool,
    pub ts: i64,
}
