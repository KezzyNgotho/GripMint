use crate::{
    constants::*,
    error::GripMintError,
    state::{Vault, VaultAssets},
};
use anchor_lang::prelude::*;
use anchor_lang::solana_program::{
    instruction::{AccountMeta, Instruction},
    program::invoke_signed,
};
use anchor_lang::AccountDeserialize;
use anchor_spl::token_interface::{Mint, TokenAccount};
use pyth_solana_receiver_sdk::{error::GetPriceError, price_update::PriceUpdateV2};

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, Debug, PartialEq, Eq)]
pub enum StrategyAsset {
    Usdc,
    Wsol,
}

impl StrategyAsset {
    pub fn code(self) -> u8 {
        match self {
            StrategyAsset::Usdc => 0,
            StrategyAsset::Wsol => 1,
        }
    }
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Debug)]
pub struct StrategyParamsV2 {
    pub target_program: Pubkey,
    /// Input amount in the selected asset's native decimals (USDC 6dp or wSOL 9dp).
    pub amount_in: u64,
    pub decision_hash: [u8; 32],
    pub asset: StrategyAsset,
    /// When true, forward `ix_data` to `target_program` with remaining accounts and
    /// verify the post-CPI balance delta. When false, only attest the decision hash
    /// for a follow-up `execute_transfer`.
    pub execute_via_cpi: bool,
    /// Instruction data for the target program (must be empty when not executing).
    pub ix_data: Vec<u8>,
}

#[derive(Accounts)]
pub struct ExecuteStrategyV2<'info> {
    pub session: Signer<'info>,
    #[account(mut, seeds = [VAULT_SEED, vault.owner.as_ref()], bump = vault.bump)]
    pub vault: Account<'info, Vault>,
    /// CHECK: PDA authority that must own both vault token accounts.
    #[account(seeds = [VAULT_AUTH_SEED, vault.key().as_ref()], bump = vault.auth_bump)]
    pub vault_authority: UncheckedAccount<'info>,
    #[account(mut, seeds = [ASSET_SEED, vault.key().as_ref()], bump = vault_assets.bump)]
    pub vault_assets: Account<'info, VaultAssets>,
    pub usdc_mint: InterfaceAccount<'info, Mint>,
    pub wsol_mint: InterfaceAccount<'info, Mint>,
    #[account(mut)]
    pub vault_usdc: InterfaceAccount<'info, TokenAccount>,
    #[account(mut)]
    pub vault_wsol: InterfaceAccount<'info, TokenAccount>,
    /// CHECK: Pyth receiver account; owner and discriminator are checked below.
    #[account(owner = pyth_solana_receiver_sdk::ID)]
    pub price_update: UncheckedAccount<'info>,
}

/// Convert a wSOL balance (9 decimals) to USDC 6-decimal value using a Pyth price
/// with an arbitrary exponent. Returns `None` on overflow.
pub fn wsol_value_e6(balance: u64, price: i64, exponent: i32) -> Option<u128> {
    if price <= 0 {
        return None;
    }
    let mut value = (balance as u128).checked_mul(price as u128)?;
    let scale = exponent.checked_sub(3)?;
    if scale >= 0 {
        let factor = 10u128.checked_pow(scale as u32)?;
        value = value.checked_mul(factor)?;
    } else {
        let factor = 10u128.checked_pow((-scale) as u32)?;
        value = value.checked_div(factor)?;
    }
    Some(value)
}

/// Normalize a Pyth integer value with an arbitrary exponent to USD 6dp.
pub fn usd_e6(value: u64, exponent: i32) -> Option<u64> {
    let mut normalized = value as u128;
    let scale = exponent.checked_add(6)?;
    if scale >= 0 {
        normalized = normalized.checked_mul(10u128.checked_pow(scale as u32)?)?;
    } else {
        normalized = normalized.checked_div(10u128.checked_pow((-scale) as u32)?)?;
    }
    u64::try_from(normalized).ok()
}

pub fn verified_equity_e6(
    usdc_amount: u64,
    wsol_amount: u64,
    price: i64,
    exponent: i32,
) -> Result<u64> {
    let usdc = usdc_amount as u128;
    let wsol = wsol_value_e6(wsol_amount, price, exponent).ok_or(GripMintError::MathOverflow)?;
    let total = usdc.checked_add(wsol).ok_or(GripMintError::MathOverflow)?;
    require!(total <= u64::MAX as u128, GripMintError::MathOverflow);
    Ok(total as u64)
}

fn check_day_start(v: &Vault, assets: &VaultAssets, equity: u64) -> Result<()> {
    if assets.day_start_equity_e6 > 0 && equity < assets.day_start_equity_e6 {
        let loss_bps = ((assets.day_start_equity_e6 - equity) as u128)
            .saturating_mul(BPS_DENOMINATOR as u128)
            / (assets.day_start_equity_e6 as u128);
        require!(loss_bps <= v.daily_loss_bps as u128, GripMintError::DailyLimitExceeded);
    }
    Ok(())
}

/// True when `ai` is an SPL Token / Token-2022 account whose authority is the
/// vault PDA. Such accounts must be explicitly pinned in `VaultAssets`; a
/// generic CPI may not write to any other vault-owned token account.
fn is_unpinned_vault_token_account(ai: &AccountInfo, authority: &Pubkey) -> bool {
    if ai.owner != &anchor_spl::token::ID && ai.owner != &anchor_spl::token_2022::ID {
        return false;
    }
    let data = match ai.try_borrow_data() {
        Ok(data) => data,
        // If the account data cannot be inspected, fail closed.
        Err(_) => return true,
    };
    match TokenAccount::try_deserialize(&mut &data[..]) {
        Ok(account) => account.owner == *authority,
        // Not a token account (for example a mint); the token program will
        // reject it if the CPI actually needs a token account.
        Err(_) => false,
    }
}

/// The pinned vault token accounts must still be usable after a CPI. This
/// blocks a target program from delegating, setting a close authority, changing
/// ownership, or otherwise mutating the vault's payment accounts.
fn check_pinned_account_hygiene(
    account: &TokenAccount,
    authority: Pubkey,
    mint: Pubkey,
) -> Result<()> {
    require!(
        account.owner == authority && account.mint == mint,
        GripMintError::InvalidAssetAccount
    );
    require!(
        account.delegate.is_none() && account.delegated_amount == 0,
        GripMintError::InvalidCpiAccount
    );
    require!(
        account.close_authority.is_none(),
        GripMintError::InvalidCpiAccount
    );
    Ok(())
}

pub fn handle_execute_strategy_v2(
    ctx: Context<ExecuteStrategyV2>,
    params: StrategyParamsV2,
) -> Result<()> {
    let v = &mut ctx.accounts.vault;
    let assets = &mut ctx.accounts.vault_assets;
    let now = Clock::get()?.unix_timestamp;

    require!(assets.is_configured(), GripMintError::InvalidAssetConfig);
    require!(assets.vault == v.key(), GripMintError::InvalidAssetConfig);
    require!(params.amount_in > 0, GripMintError::InvalidAmount);
    require!(
        params.decision_hash != [0u8; 32],
        GripMintError::MissingDecisionHash
    );
    require!(
        assets.last_decision_hash != params.decision_hash,
        GripMintError::DecisionHashAlreadyUsed
    );
    require!(!v.paused, GripMintError::Unauthorized);
    require!(
        v.is_session_valid(ctx.accounts.session.key(), now),
        GripMintError::SessionNotActive
    );
    require!(v.session_can_rebalance, GripMintError::ScopeNotAllowed);
    require!(
        v.allowed_programs
            .iter()
            .any(|p| p == &params.target_program),
        GripMintError::ProtocolNotWhitelisted
    );
    if params.execute_via_cpi {
        require!(
            params.target_program != crate::id(),
            GripMintError::InvalidCpiTarget
        );
        require!(
            params.ix_data.len() <= MAX_CPI_DATA_LEN
                && ctx.remaining_accounts.len() <= MAX_CPI_ACCOUNTS,
            GripMintError::InvalidCpiData
        );
    } else {
        require!(params.ix_data.is_empty(), GripMintError::InvalidCpiData);
    }
    require!(
        v.cooldown_secs <= 0
            || v.last_action_ts == 0
            || now.saturating_sub(v.last_action_ts) >= v.cooldown_secs,
        GripMintError::CooldownNotElapsed
    );

    let authority = ctx.accounts.vault_authority.key();
    let (usdc_amount, wsol_amount) = {
        let usdc = &ctx.accounts.vault_usdc;
        let wsol = &ctx.accounts.vault_wsol;
        require!(
            usdc.key() == assets.usdc_account,
            GripMintError::InvalidAssetAccount
        );
        require!(
            wsol.key() == assets.wsol_account,
            GripMintError::InvalidAssetAccount
        );
        require!(
            usdc.mint == assets.usdc_mint,
            GripMintError::InvalidAssetAccount
        );
        require!(
            wsol.mint == assets.wsol_mint,
            GripMintError::InvalidAssetAccount
        );
        require!(usdc.owner == authority, GripMintError::InvalidAssetAccount);
        require!(wsol.owner == authority, GripMintError::InvalidAssetAccount);
        require!(
            ctx.accounts.usdc_mint.key() == assets.usdc_mint,
            GripMintError::InvalidAssetAccount
        );
        require!(
            ctx.accounts.wsol_mint.key() == assets.wsol_mint,
            GripMintError::InvalidAssetAccount
        );
        require!(
            ctx.accounts.usdc_mint.decimals == 6,
            GripMintError::InvalidAssetAccount
        );
        require!(
            ctx.accounts.wsol_mint.decimals == 9,
            GripMintError::InvalidAssetAccount
        );
        (usdc.amount, wsol.amount)
    };

    let data = ctx.accounts.price_update.try_borrow_data()?;
    let mut slice: &[u8] = &data;
    let price_update = PriceUpdateV2::try_deserialize(&mut slice)
        .map_err(|_| error!(GripMintError::InvalidOraclePrice))?;
    let clock = Clock::get()?;
    let price = price_update
        .get_price_no_older_than(
            &clock,
            assets.max_oracle_age_sec as u64,
            &assets.sol_feed_id,
        )
        .map_err(|e| match e {
            GetPriceError::PriceTooOld => error!(GripMintError::StaleOracle),
            GetPriceError::MismatchedFeedId => error!(GripMintError::InvalidOracleFeed),
            GetPriceError::InsufficientVerificationLevel => error!(GripMintError::UnverifiedOracle),
            _ => error!(GripMintError::InvalidOraclePrice),
        })?;

    require!(price.price > 0, GripMintError::InvalidOraclePrice);
    require!(
        price.publish_time <= now.saturating_add(60),
        GripMintError::InvalidOraclePrice
    );
    let spot = price.price as u128;
    let conf = price.conf as u128;
    let conf_bps = conf
        .saturating_mul(BPS_DENOMINATOR as u128)
        .checked_div(spot)
        .unwrap_or(u128::MAX);
    require!(
        conf_bps <= assets.max_conf_bps as u128,
        GripMintError::ExcessiveOracleUncertainty
    );

    let conf_i = i64::try_from(price.conf).map_err(|_| error!(GripMintError::MathOverflow))?;
    let conservative_price = price
        .price
        .checked_sub(conf_i.saturating_mul(2))
        .ok_or(GripMintError::MathOverflow)?;
    require!(conservative_price > 0, GripMintError::InvalidOraclePrice);

    let pre_equity = verified_equity_e6(
        usdc_amount,
        wsol_amount,
        conservative_price,
        price.exponent,
    )?;
    require!(pre_equity > 0, GripMintError::InvalidEquity);

    // Convert the input amount to USDC 6dp notional before applying the caps.
    // This keeps USDC and wSOL strategies on the same risk denominator.
    let amount_notional_e6: u128 = match params.asset {
        StrategyAsset::Usdc => {
            require!(
                params.amount_in <= usdc_amount,
                GripMintError::InvalidAmount
            );
            params.amount_in as u128
        }
        StrategyAsset::Wsol => {
            require!(
                params.amount_in <= wsol_amount,
                GripMintError::InvalidAmount
            );
            wsol_value_e6(params.amount_in, conservative_price, price.exponent)
                .ok_or(GripMintError::MathOverflow)?
        }
    };
    require!(amount_notional_e6 > 0, GripMintError::InvalidAmount);
    require!(
        amount_notional_e6 <= pre_equity as u128,
        GripMintError::PositionLimitExceeded
    );
    let pos_bps = amount_notional_e6
        .saturating_mul(BPS_DENOMINATOR as u128)
        / (pre_equity as u128);
    require!(
        pos_bps <= v.max_position_bps as u128,
        GripMintError::PositionLimitExceeded
    );

    if assets.day_start_ts == 0 || now.saturating_sub(assets.day_start_ts) >= 86_400 {
        assets.day_start_ts = now;
        assets.day_start_equity_e6 = pre_equity;
    }
    check_day_start(v, assets, pre_equity)?;

    let mut post_equity = pre_equity;
    let mut spent_in: u64 = 0;
    let mut received_out: u64 = 0;
    if params.execute_via_cpi {
        let vault_key = v.key();
        let signer_seeds: &[&[u8]] = &[VAULT_AUTH_SEED, vault_key.as_ref(), &[v.auth_bump]];
        let signer = &[signer_seeds];
        let target = params.target_program;
        let vault_auth_key = ctx.accounts.vault_authority.key();

        let mut metas = Vec::with_capacity(ctx.remaining_accounts.len());
        let mut infos: Vec<AccountInfo> = Vec::with_capacity(ctx.remaining_accounts.len());
        for ai in ctx.remaining_accounts.iter() {
            require!(
                ai.key() != crate::id(),
                GripMintError::InvalidCpiAccount
            );
            // The target program account may be present in the outer transaction
            // so the runtime can load it, but it is not an inner instruction account.
            if ai.key() == target {
                continue;
            }
            // Only the pinned USDC/wSOL accounts may be written as vault-owned
            // token accounts. This stops a generic CPI from draining side
            // accounts that share the vault authority.
            let pinned = ai.key() == assets.usdc_account || ai.key() == assets.wsol_account;
            if ai.is_writable && !pinned && is_unpinned_vault_token_account(ai, &vault_auth_key) {
                return Err(GripMintError::InvalidCpiAccount.into());
            }
            let is_signer = ai.is_signer || ai.key() == vault_auth_key;
            if ai.is_writable {
                metas.push(AccountMeta::new(ai.key(), is_signer));
            } else {
                metas.push(AccountMeta::new_readonly(ai.key(), is_signer));
            }
            infos.push(ai.clone());
        }

        let cpi_ix = Instruction {
            program_id: target,
            accounts: metas,
            data: params.ix_data.clone(),
        };
        invoke_signed(&cpi_ix, &infos, signer)?;

        ctx.accounts.vault_usdc.reload()?;
        ctx.accounts.vault_wsol.reload()?;
        check_pinned_account_hygiene(
            &ctx.accounts.vault_usdc,
            authority,
            assets.usdc_mint,
        )?;
        check_pinned_account_hygiene(
            &ctx.accounts.vault_wsol,
            authority,
            assets.wsol_mint,
        )?;

        let post_usdc = ctx.accounts.vault_usdc.amount;
        let post_wsol = ctx.accounts.vault_wsol.amount;
        let (pre_input, post_input, pre_output, post_output) = match params.asset {
            StrategyAsset::Usdc => (usdc_amount, post_usdc, wsol_amount, post_wsol),
            StrategyAsset::Wsol => (wsol_amount, post_wsol, usdc_amount, post_usdc),
        };
        spent_in = pre_input.saturating_sub(post_input);
        received_out = post_output.saturating_sub(pre_output);
        // `amount_in` is an actual spend cap, not just a position-size input.
        require!(
            spent_in <= params.amount_in,
            GripMintError::CpiAmountExceeded
        );

        post_equity = verified_equity_e6(
            post_usdc,
            post_wsol,
            conservative_price,
            price.exponent,
        )?;
        require!(post_equity > 0, GripMintError::InvalidEquity);

        // A single CPI may not lose more than the vault's configured daily-loss
        // budget. Positive PnL is always allowed.
        let max_loss = (pre_equity as u128)
            .saturating_mul(v.daily_loss_bps as u128)
            / (BPS_DENOMINATOR as u128);
        let loss = (pre_equity as u128).saturating_sub(post_equity as u128);
        require!(loss <= max_loss, GripMintError::DailyLimitExceeded);
        check_day_start(v, assets, post_equity)?;
    }

    assets.last_decision_hash = params.decision_hash;
    assets.last_decision_pending = !params.execute_via_cpi;
    if params.execute_via_cpi {
        v.last_action_ts = now;
    }

    emit!(StrategyExecutedV2 {
        vault: v.key(),
        session_key: ctx.accounts.session.key(),
        target: params.target_program,
        decision_hash: params.decision_hash,
        pre_equity_e6: pre_equity,
        post_equity_e6: post_equity,
        amount_in: params.amount_in,
        spent_in,
        received_out,
        notional_e6: amount_notional_e6 as u64,
        asset: params.asset.code(),
        cpi_executed: params.execute_via_cpi,
        sol_price_e6: usd_e6(price.price as u64, price.exponent)
            .ok_or(GripMintError::MathOverflow)?,
        sol_conf_e6: usd_e6(price.conf, price.exponent).ok_or(GripMintError::MathOverflow)?,
        oracle_publish_time: price.publish_time,
        slot: clock.slot,
        timestamp: now,
    });
    Ok(())
}

#[event]
pub struct StrategyExecutedV2 {
    pub vault: Pubkey,
    pub session_key: Pubkey,
    pub target: Pubkey,
    pub decision_hash: [u8; 32],
    pub pre_equity_e6: u64,
    pub post_equity_e6: u64,
    pub amount_in: u64,
    pub spent_in: u64,
    pub received_out: u64,
    pub notional_e6: u64,
    pub asset: u8,
    pub cpi_executed: bool,
    pub sol_price_e6: u64,
    pub sol_conf_e6: u64,
    pub oracle_publish_time: i64,
    pub slot: u64,
    pub timestamp: i64,
}
