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
}
