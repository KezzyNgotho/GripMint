use anchor_lang::prelude::*;
use crate::{constants::*, error::GripMintError, state::Vault, instructions::initialize_vault::VaultRules};

#[derive(Accounts)]
pub struct SetRules<'info> {
    pub owner: Signer<'info>,
    #[account(mut, seeds = [VAULT_SEED, owner.key().as_ref()], bump = vault.bump, has_one = owner)]
    pub vault: Account<'info, Vault>,
}

pub fn handle_set_rules(ctx: Context<SetRules>, rules: VaultRules) -> Result<()> {
    require!(rules.daily_loss_bps <= BPS_DENOMINATOR, GripMintError::InvalidRule);
    require!(rules.max_position_bps <= BPS_DENOMINATOR, GripMintError::InvalidRule);
    require!(rules.allowed_programs.len() <= MAX_PROTOCOLS, GripMintError::InvalidRule);
    let v = &mut ctx.accounts.vault;
    v.daily_loss_bps = rules.daily_loss_bps;
    v.max_position_bps = rules.max_position_bps;
    v.cooldown_secs = rules.cooldown_secs;
    v.allowed_programs = rules.allowed_programs;
    Ok(())
}
