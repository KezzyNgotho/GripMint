use crate::{
    constants::{ASSET_SEED, VAULT_SEED},
    error::GripMintError,
    state::{Vault, VaultAssets},
};
use anchor_lang::prelude::*;
use anchor_lang::system_program::{self, Transfer};

#[derive(Accounts)]
pub struct MigrateAssets<'info> {
    #[account(mut)]
    pub owner: Signer<'info>,
    #[account(seeds = [VAULT_SEED, owner.key().as_ref()], bump = vault.bump, has_one = owner)]
    pub vault: Account<'info, Vault>,
    /// CHECK: owner, discriminator, PDA seeds, and size are verified in the handler.
    #[account(mut, seeds = [ASSET_SEED, vault.key().as_ref()], bump)]
    pub vault_assets: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
}

/// Grow a pre-CPI `VaultAssets` account by one byte to add
/// `last_decision_pending`. The old Borsh fields are unchanged, so appending a
/// zero byte preserves all configuration and clears the pending flag.
pub fn handle_migrate_assets(ctx: Context<MigrateAssets>) -> Result<()> {
    let info = ctx.accounts.vault_assets.to_account_info();
    require!(info.owner == &crate::id(), GripMintError::Unauthorized);

    let new_len = 8 + VaultAssets::INIT_SPACE;
    let old_len = new_len.saturating_sub(1);
    let current_len = info.data_len();

    {
        let data = info.try_borrow_data()?;
        require!(
            data.len() >= 8 && data.starts_with(VaultAssets::DISCRIMINATOR),
            GripMintError::InvalidAssetConfig
        );
    }

    if current_len == new_len {
        return Ok(());
    }
    require!(
        current_len == old_len,
        GripMintError::InvalidAssetConfig
    );

    let rent = Rent::get()?;
    let required_lamports = rent.minimum_balance(new_len);
    let current_lamports = info.lamports();
    if required_lamports > current_lamports {
        let diff = required_lamports - current_lamports;
        let cpi = CpiContext::new(
            ctx.accounts.system_program.key(),
            Transfer {
                from: ctx.accounts.owner.to_account_info(),
                to: info.clone(),
            },
        );
        system_program::transfer(cpi, diff)?;
    }

    info.resize(new_len)?;
    {
        let mut data = info.try_borrow_mut_data()?;
        data[new_len - 1] = 0;
    }
    Ok(())
}
