pub mod constants;
pub mod error;
pub mod instructions;
pub mod state;
pub mod validation;

use anchor_lang::prelude::*;

pub use instructions::*;
pub use state::*;

declare_id!("AnmERdRwktajhvp6fRcqwg1nBFbdGsJug3o3fcBQ8Unv");

#[program]
pub mod gripmint_vault {
    use super::*;

    pub fn initialize_vault(ctx: Context<InitializeVault>, rules: VaultRules) -> Result<()> {
        instructions::initialize_vault::handle_initialize_vault(ctx, rules)
    }

    pub fn set_rules(ctx: Context<SetRules>, rules: VaultRules) -> Result<()> {
        instructions::set_rules::handle_set_rules(ctx, rules)
    }

    pub fn set_paused(ctx: Context<SetPaused>, paused: bool) -> Result<()> {
        instructions::set_paused::handle_set_paused(ctx, paused)
    }

    pub fn delegate_session(
        ctx: Context<DelegateSession>,
        session_key: Pubkey,
        expires_at: i64,
        can_rebalance: bool,
    ) -> Result<()> {
        instructions::delegate_session::handle_delegate_session(
            ctx,
            session_key,
            expires_at,
            can_rebalance,
        )
    }

    pub fn execute_strategy(ctx: Context<ExecuteStrategy>, action: StrategyAction) -> Result<()> {
        instructions::execute_strategy::handle_execute_strategy(ctx, action)
    }

    pub fn set_assets(ctx: Context<SetAssets>, config: VaultAssetConfig) -> Result<()> {
        instructions::set_assets::handle_set_assets(ctx, config)
    }

    pub fn execute_strategy_v2(
        ctx: Context<ExecuteStrategyV2>,
        params: StrategyParamsV2,
    ) -> Result<()> {
        instructions::execute_strategy_v2::handle_execute_strategy_v2(ctx, params)
    }

    pub fn migrate_assets(ctx: Context<MigrateAssets>) -> Result<()> {
        instructions::migrate_assets::handle_migrate_assets(ctx)
    }

    pub fn withdraw_owner(ctx: Context<WithdrawOwner>, amount: u64) -> Result<()> {
        instructions::withdraw_owner::handle_withdraw_owner(ctx, amount)
    }

    pub fn deposit(ctx: Context<Deposit>, amount: u64) -> Result<()> {
        instructions::deposit::handle_deposit(ctx, amount)
    }

    pub fn execute_transfer(
        ctx: Context<ExecuteTransfer>,
        target_program: Pubkey,
        amount: u64,
        decision_hash: [u8; 32],
    ) -> Result<()> {
        instructions::execute_transfer::handle_execute_transfer(
            ctx,
            target_program,
            amount,
            decision_hash,
        )
    }
}
