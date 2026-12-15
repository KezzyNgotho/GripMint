use anchor_lang::prelude::*;
use crate::{
    constants::VAULT_SEED,
    instructions::initialize_vault::VaultRules,
    state::Vault,
    validation::validate_rules,
};

#[derive(Accounts)]
pub struct SetRules<'info> {
    pub owner: Signer<'info>,
    #[account(mut, seeds = [VAULT_SEED, owner.key().as_ref()], bump = vault.bump, has_one = owner)]
    pub vault: Account<'info, Vault>,
}

pub fn handle_set_rules(ctx: Context<SetRules>, rules: VaultRules) -> Result<()> {
    validate_rules(&rules)?;
    let v = &mut ctx.accounts.vault;
    v.daily_loss_bps = rules.daily_loss_bps;
    v.max_position_bps = rules.max_position_bps;
    v.cooldown_secs = rules.cooldown_secs;
    v.allowed_programs = rules.allowed_programs;
    Ok(())
}
