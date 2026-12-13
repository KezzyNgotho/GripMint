pub mod constants;
pub mod error;
pub mod instructions;
pub mod state;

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

    pub fn delegate_session(ctx: Context<DelegateSession>, session_key: Pubkey, expires_at: i64, can_rebalance: bool) -> Result<()> {
        instructions::delegate_session::handle_delegate_session(ctx, session_key, expires_at, can_rebalance)
    }

    pub fn execute_strategy(ctx: Context<ExecuteStrategy>, action: StrategyAction) -> Result<()> {
        instructions::execute_strategy::handle_execute_strategy(ctx, action)
    }

    pub fn withdraw_owner(ctx: Context<WithdrawOwner>, amount: u64) -> Result<()> {
        instructions::withdraw_owner::handle_withdraw_owner(ctx, amount)
    }

    pub fn deposit(ctx: Context<Deposit>, amount: u64) -> Result<()> {
        instructions::deposit::handle_deposit(ctx, amount)
    }

    pub fn execute_transfer(ctx: Context<ExecuteTransfer>, target_program: Pubkey, amount: u64) -> Result<()> {
        instructions::execute_transfer::handle_execute_transfer(ctx, target_program, amount)
    }
}
