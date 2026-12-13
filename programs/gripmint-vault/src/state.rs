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
        self.session_active && self.session_key == key && (self.session_expires_at == 0 || now <= self.session_expires_at)
    }
}
