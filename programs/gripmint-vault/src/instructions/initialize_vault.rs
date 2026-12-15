use anchor_lang::prelude::*;
use crate::{constants::*, state::Vault, validation::validate_rules};

#[derive(AnchorSerialize, AnchorDeserialize, Clone)]
pub struct VaultRules {
    pub daily_loss_bps: u16,
    pub max_position_bps: u16,
    pub cooldown_secs: i64,
    pub allowed_programs: Vec<Pubkey>,
}

#[derive(Accounts)]
pub struct InitializeVault<'info> {
    #[account(mut)]
    pub owner: Signer<'info>,
    #[account(
        init,
        payer = owner,
        space = 8 + Vault::INIT_SPACE,
        seeds = [VAULT_SEED, owner.key().as_ref()],
        bump
    )]
    pub vault: Account<'info, Vault>,
    /// CHECK: PDA authority for vault-owned token accounts / CPI signing.
    #[account(seeds = [VAULT_AUTH_SEED, vault.key().as_ref()], bump)]
    pub vault_authority: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
}

pub fn handle_initialize_vault(ctx: Context<InitializeVault>, rules: VaultRules) -> Result<()> {
    validate_rules(&rules)?;
    let v = &mut ctx.accounts.vault;
    v.owner = ctx.accounts.owner.key();
    v.session_key = Pubkey::default();
    v.session_expires_at = 0;
    v.session_active = false;
    v.session_can_rebalance = false;
    v.daily_loss_bps = rules.daily_loss_bps;
    v.max_position_bps = rules.max_position_bps;
    v.cooldown_secs = rules.cooldown_secs;
    v.last_action_ts = 0;
    v.day_start_ts = 0;
    v.day_start_equity = 0;
    v.paused = false;
    v.bump = ctx.bumps.vault;
    v.auth_bump = ctx.bumps.vault_authority;
    v.allowed_programs = rules.allowed_programs;
    Ok(())
}
