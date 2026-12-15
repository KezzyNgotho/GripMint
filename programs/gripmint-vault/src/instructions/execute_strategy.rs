use anchor_lang::prelude::*;
use crate::{constants::*, error::GripMintError, state::Vault};

#[derive(AnchorSerialize, AnchorDeserialize, Clone)]
pub struct StrategyAction {
    pub target_program: Pubkey,
    pub amount: u64,
    pub current_equity: u64,
    pub expected_out_amount: u64,
}

#[derive(Accounts)]
pub struct ExecuteStrategy<'info> {
    pub session: Signer<'info>,
    #[account(mut, seeds = [VAULT_SEED, vault.owner.as_ref()], bump = vault.bump)]
    pub vault: Account<'info, Vault>,
}

/// Legacy path: trusts caller-supplied `current_equity`. Disabled in every
/// production build; only the `legacy-execute` test feature runs the body.
#[allow(unreachable_code)]
pub fn handle_execute_strategy(ctx: Context<ExecuteStrategy>, action: StrategyAction) -> Result<()> {
    require!(LEGACY_EXECUTE_ENABLED, GripMintError::LegacyPathDisabled);
    let v = &mut ctx.accounts.vault;
    let now = Clock::get()?.unix_timestamp;
    require!(!v.paused, GripMintError::Unauthorized);
    require!(v.is_session_valid(ctx.accounts.session.key(), now), GripMintError::SessionNotActive);
    require!(v.session_can_rebalance, GripMintError::ScopeNotAllowed);
    require!(v.allowed_programs.iter().any(|p| p == &action.target_program), GripMintError::ProtocolNotWhitelisted);
    require!(v.cooldown_secs <= 0 || v.last_action_ts == 0 || now.saturating_sub(v.last_action_ts) >= v.cooldown_secs, GripMintError::CooldownNotElapsed);

    // daily loss guard first (do not reset snapshot on a losing day)
    let initialized = v.day_start_ts != 0 || v.day_start_equity != 0;
    if initialized && now.saturating_sub(v.day_start_ts) < 86_400 {
        if v.day_start_equity > 0 && action.current_equity < v.day_start_equity {
            let loss_bps = ((v.day_start_equity - action.current_equity) as u128)
                .saturating_mul(BPS_DENOMINATOR as u128) / (v.day_start_equity as u128);
            require!(loss_bps <= v.daily_loss_bps as u128, GripMintError::DailyLimitExceeded);
        }
    } else {
        v.day_start_ts = now;
        v.day_start_equity = action.current_equity;
    }
    if action.current_equity > 0 {
        let pos_bps = (action.amount as u128).saturating_mul(BPS_DENOMINATOR as u128) / (action.current_equity as u128);
        require!(pos_bps <= v.max_position_bps as u128, GripMintError::PositionLimitExceeded);
    }

    v.last_action_ts = now;
    emit!(StrategyExecuted { vault: v.key(), target: action.target_program, amount: action.amount, ts: now });
    Ok(())
}

#[event]
pub struct StrategyExecuted {
    pub vault: Pubkey,
    pub target: Pubkey,
    pub amount: u64,
    pub ts: i64,
}
