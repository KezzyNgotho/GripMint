use anchor_lang::prelude::*;

#[error_code]
pub enum GripMintError {
    #[msg("Unauthorized")]
    Unauthorized,
    #[msg("Session key is not active")]
    SessionNotActive,
    #[msg("Session key expired")]
    SessionExpired,
    #[msg("Session scope not allowed")]
    ScopeNotAllowed,
    #[msg("Protocol not whitelisted")]
    ProtocolNotWhitelisted,
    #[msg("Daily loss limit exceeded")]
    DailyLimitExceeded,
    #[msg("Position size limit exceeded")]
    PositionLimitExceeded,
    #[msg("Cooldown not elapsed")]
    CooldownNotElapsed,
    #[msg("Invalid rule configuration")]
    InvalidRule,
    #[msg("Math overflow")]
    MathOverflow,
    #[msg("Oracle feed is stale")]
    StaleOracle,
    #[msg("Oracle feed does not match the configured SOL/USD feed")]
    InvalidOracleFeed,
    #[msg("Oracle update is not sufficiently verified")]
    UnverifiedOracle,
    #[msg("Oracle price is invalid")]
    InvalidOraclePrice,
    #[msg("Oracle confidence interval is too wide")]
    ExcessiveOracleUncertainty,
    #[msg("Vault asset configuration is invalid or incomplete")]
    InvalidAssetConfig,
    #[msg("Asset account does not match the configured vault asset")]
    InvalidAssetAccount,
    #[msg("Verified equity is zero")]
    InvalidEquity,
    #[msg("A non-zero decision hash is required")]
    MissingDecisionHash,
    #[msg("Legacy execute path is disabled")]
    LegacyPathDisabled,
    #[msg("Decision hash has already been used")]
    DecisionHashAlreadyUsed,
    #[msg("Action amount must be greater than zero")]
    InvalidAmount,
    #[msg("Session key must be a non-default pubkey")]
    InvalidSessionKey,
    #[msg("Session expiry must be in the future and within the maximum TTL")]
    InvalidSessionExpiry,
    #[msg("Transfer destination is not the owner or a configured vault account")]
    InvalidDestination,
    #[msg("No matching approved decision hash; run execute_strategy_v2 first")]
    DecisionNotApproved,
    #[msg("CPI target program is invalid for this instruction")]
    InvalidCpiTarget,
    #[msg("CPI instruction data or account list exceeds the allowed bounds")]
    InvalidCpiData,
    #[msg("CPI account list contains a disallowed account")]
    InvalidCpiAccount,
    #[msg("CPI spent more than the approved amount_in")]
    CpiAmountExceeded,
}
