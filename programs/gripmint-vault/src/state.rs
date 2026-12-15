use anchor_lang::prelude::*;

#[account]
#[derive(InitSpace)]
pub struct Vault {
    pub owner: Pubkey,
    pub session_key: Pubkey,
    pub session_expires_at: i64,
    pub session_active: bool,
    pub session_can_rebalance: bool,
    pub daily_loss_bps: u16,
    pub max_position_bps: u16,
    pub cooldown_secs: i64,
    pub last_action_ts: i64,
    pub day_start_ts: i64,
    pub day_start_equity: u64,
    pub paused: bool,
    pub bump: u8,
    pub auth_bump: u8,
    #[max_len(8)]
    pub allowed_programs: Vec<Pubkey>,
}

impl Vault {
    pub fn is_owner(&self, key: Pubkey) -> bool {
        self.owner == key
    }

    pub fn is_session_valid(&self, key: Pubkey, now: i64) -> bool {
        self.session_active
            && self.session_key == key
            && key != Pubkey::default()
            && self.session_expires_at > now
    }
}

#[account]
#[derive(InitSpace)]
pub struct VaultAssets {
    pub vault: Pubkey,
    pub usdc_mint: Pubkey,
    pub wsol_mint: Pubkey,
    pub usdc_account: Pubkey,
    pub wsol_account: Pubkey,
    pub sol_feed_id: [u8; 32],
    pub max_oracle_age_sec: u32,
    pub max_conf_bps: u16,
    pub last_decision_hash: [u8; 32],
    pub day_start_ts: i64,
    pub day_start_equity_e6: u64,
    pub bump: u8,
    /// True when `last_decision_hash` is an approved-but-unconsumed decision
    /// waiting for `execute_transfer`. False when it records the most recent
    /// decision already executed by `execute_strategy_v2`.
    pub last_decision_pending: bool,
}

impl VaultAssets {
    pub fn is_configured(&self) -> bool {
        self.usdc_mint != Pubkey::default()
            && self.wsol_mint != Pubkey::default()
            && self.usdc_account != Pubkey::default()
            && self.wsol_account != Pubkey::default()
            && self.sol_feed_id != [0u8; 32]
    }
}
