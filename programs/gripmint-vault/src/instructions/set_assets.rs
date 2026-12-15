use crate::{
    constants::*,
    error::GripMintError,
    state::{Vault, VaultAssets},
    validation::{MAX_CONF_BPS, MAX_ORACLE_AGE_SEC},
};
use anchor_lang::prelude::*;

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Debug)]
pub struct VaultAssetConfig {
    pub usdc_mint: Pubkey,
    pub wsol_mint: Pubkey,
    pub usdc_account: Pubkey,
    pub wsol_account: Pubkey,
    pub sol_feed_id: [u8; 32],
    pub max_oracle_age_sec: u32,
    pub max_conf_bps: u16,
}

#[derive(Accounts)]
pub struct SetAssets<'info> {
    #[account(mut)]
    pub owner: Signer<'info>,
    #[account(seeds = [VAULT_SEED, owner.key().as_ref()], bump = vault.bump, has_one = owner)]
    pub vault: Account<'info, Vault>,
    #[account(
        init_if_needed,
        payer = owner,
        space = 8 + VaultAssets::INIT_SPACE,
        seeds = [ASSET_SEED, vault.key().as_ref()],
        bump
    )]
    pub vault_assets: Account<'info, VaultAssets>,
    pub system_program: Program<'info, System>,
}

pub fn handle_set_assets(ctx: Context<SetAssets>, config: VaultAssetConfig) -> Result<()> {
    require!(
        ctx.accounts.vault.owner == ctx.accounts.owner.key(),
        GripMintError::Unauthorized
    );
    require!(
        config.usdc_mint != Pubkey::default(),
        GripMintError::InvalidAssetConfig
    );
    require!(
        config.wsol_mint != Pubkey::default(),
        GripMintError::InvalidAssetConfig
    );
    require!(
        config.usdc_mint != config.wsol_mint,
        GripMintError::InvalidAssetConfig
    );
    require!(
        config.usdc_account != Pubkey::default(),
        GripMintError::InvalidAssetConfig
    );
    require!(
        config.wsol_account != Pubkey::default(),
        GripMintError::InvalidAssetConfig
    );
    require!(
        config.usdc_account != config.wsol_account,
        GripMintError::InvalidAssetConfig
    );
    require!(
        config.sol_feed_id != [0u8; 32],
        GripMintError::InvalidAssetConfig
    );
    require!(
        config.max_oracle_age_sec > 0 && config.max_oracle_age_sec <= MAX_ORACLE_AGE_SEC,
        GripMintError::InvalidAssetConfig
    );
    require!(
        config.max_conf_bps > 0 && config.max_conf_bps <= MAX_CONF_BPS,
        GripMintError::InvalidAssetConfig
    );

    let assets = &mut ctx.accounts.vault_assets;
    assets.vault = ctx.accounts.vault.key();
    assets.usdc_mint = config.usdc_mint;
    assets.wsol_mint = config.wsol_mint;
    assets.usdc_account = config.usdc_account;
    assets.wsol_account = config.wsol_account;
    assets.sol_feed_id = config.sol_feed_id;
    assets.max_oracle_age_sec = config.max_oracle_age_sec;
    assets.max_conf_bps = config.max_conf_bps;
    assets.bump = ctx.bumps.vault_assets;
    assets.last_decision_hash = [0u8; 32];
    assets.last_decision_pending = false;
    Ok(())
}
