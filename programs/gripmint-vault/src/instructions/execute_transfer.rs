use anchor_lang::prelude::*;
use anchor_spl::token_interface::{self, Mint, TokenAccount, TokenInterface, TransferChecked};
use crate::{constants::*, error::GripMintError, state::Vault};

#[derive(Accounts)]
pub struct ExecuteTransfer<'info> {
    pub session: Signer<'info>,
    #[account(mut, seeds = [VAULT_SEED, vault.owner.as_ref()], bump = vault.bump)]
    pub vault: Account<'info, Vault>,
    /// CHECK: PDA signer
    #[account(seeds = [VAULT_AUTH_SEED, vault.key().as_ref()], bump = vault.auth_bump)]
    pub vault_authority: UncheckedAccount<'info>,
    pub mint: InterfaceAccount<'info, Mint>,
    #[account(mut, token::mint = mint, token::authority = vault_authority)]
    pub vault_token_account: InterfaceAccount<'info, TokenAccount>,
    #[account(mut, token::mint = mint)]
    pub destination_token_account: InterfaceAccount<'info, TokenAccount>,
    pub token_program: Interface<'info, TokenInterface>,
}

pub fn handle_execute_transfer(ctx: Context<ExecuteTransfer>, target_program: Pubkey, amount: u64) -> Result<()> {
    let v = &mut ctx.accounts.vault;
    let now = Clock::get()?.unix_timestamp;
    require!(!v.paused, GripMintError::Unauthorized);
    require!(v.is_session_valid(ctx.accounts.session.key(), now), GripMintError::SessionNotActive);
    require!(v.session_can_rebalance, GripMintError::ScopeNotAllowed);
    require!(v.allowed_programs.iter().any(|p| p == &target_program), GripMintError::ProtocolNotWhitelisted);
    require!(v.cooldown_secs <= 0 || v.last_action_ts == 0 || now - v.last_action_ts >= v.cooldown_secs, GripMintError::CooldownNotElapsed);

    let current_equity = ctx.accounts.vault_token_account.amount;
    if v.day_start_ts == 0 || now - v.day_start_ts >= 86_400 {
        v.day_start_ts = now;
        v.day_start_equity = current_equity;
    }
    if v.day_start_equity > 0 && current_equity < v.day_start_equity {
        let loss_bps = ((v.day_start_equity - current_equity) as u128)
            .saturating_mul(BPS_DENOMINATOR as u128) / (v.day_start_equity as u128);
        require!(loss_bps <= v.daily_loss_bps as u128, GripMintError::DailyLimitExceeded);
    }
    if current_equity > 0 {
        let pos_bps = (amount as u128).saturating_mul(BPS_DENOMINATOR as u128) / (current_equity as u128);
        require!(pos_bps <= v.max_position_bps as u128, GripMintError::PositionLimitExceeded);
    }

    let vault_key = v.key();
    let seeds = &[VAULT_AUTH_SEED, vault_key.as_ref(), &[v.auth_bump]];
    let signer = &[&seeds[..]];
    let cpi = CpiContext::new(
        ctx.accounts.token_program.key(),
        TransferChecked {
            from: ctx.accounts.vault_token_account.to_account_info(),
            mint: ctx.accounts.mint.to_account_info(),
            to: ctx.accounts.destination_token_account.to_account_info(),
            authority: ctx.accounts.vault_authority.to_account_info(),
        },
    ).with_signer(signer);
    token_interface::transfer_checked(cpi, amount, ctx.accounts.mint.decimals)?;

    v.last_action_ts = now;
    emit!(StrategyTransferExecuted { vault: v.key(), target: target_program, amount, ts: now });
    Ok(())
}

#[event]
pub struct StrategyTransferExecuted {
    pub vault: Pubkey,
    pub target: Pubkey,
    pub amount: u64,
    pub ts: i64,
}
