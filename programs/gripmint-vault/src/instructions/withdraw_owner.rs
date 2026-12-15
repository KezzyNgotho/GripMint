use anchor_lang::prelude::*;
use anchor_spl::token_interface::{self, Mint, TokenAccount, TokenInterface, TransferChecked};
use crate::{constants::*, error::GripMintError, state::Vault};

#[derive(Accounts)]
pub struct WithdrawOwner<'info> {
    pub owner: Signer<'info>,
    #[account(seeds = [VAULT_SEED, owner.key().as_ref()], bump = vault.bump, has_one = owner)]
    pub vault: Account<'info, Vault>,
    /// CHECK: PDA signer for vault token accounts
    #[account(seeds = [VAULT_AUTH_SEED, vault.key().as_ref()], bump = vault.auth_bump)]
    pub vault_authority: UncheckedAccount<'info>,
    pub mint: InterfaceAccount<'info, Mint>,
    #[account(mut, token::mint = mint, token::authority = vault_authority)]
    pub vault_token_account: InterfaceAccount<'info, TokenAccount>,
    #[account(mut, token::mint = mint, token::authority = owner)]
    pub owner_token_account: InterfaceAccount<'info, TokenAccount>,
    pub token_program: Interface<'info, TokenInterface>,
}

pub fn handle_withdraw_owner(ctx: Context<WithdrawOwner>, amount: u64) -> Result<()> {
    require!(amount > 0, GripMintError::InvalidAmount);
    let vault_key = ctx.accounts.vault.key();
    let seeds = &[VAULT_AUTH_SEED, vault_key.as_ref(), &[ctx.accounts.vault.auth_bump]];
    let signer = &[&seeds[..]];
    let cpi = CpiContext::new(
        ctx.accounts.token_program.key(),
        TransferChecked {
            from: ctx.accounts.vault_token_account.to_account_info(),
            mint: ctx.accounts.mint.to_account_info(),
            to: ctx.accounts.owner_token_account.to_account_info(),
            authority: ctx.accounts.vault_authority.to_account_info(),
        },
    ).with_signer(signer);
    token_interface::transfer_checked(cpi, amount, ctx.accounts.mint.decimals)?;
    emit!(Withdrawn {
        vault: vault_key,
        owner: ctx.accounts.owner.key(),
        mint: ctx.accounts.mint.key(),
        amount,
        ts: Clock::get()?.unix_timestamp,
    });
    Ok(())
}

#[event]
pub struct Withdrawn {
    pub vault: Pubkey,
    pub owner: Pubkey,
    pub mint: Pubkey,
    pub amount: u64,
    pub ts: i64,
}
