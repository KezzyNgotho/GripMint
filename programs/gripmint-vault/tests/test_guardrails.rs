use {
    anchor_lang::{
        prelude::Pubkey,
        solana_program::{
            clock::Clock, instruction::Instruction, program_option::COption,
            program_pack::Pack, system_program,
        },
        AccountDeserialize, Discriminator, InstructionData, ToAccountMetas,
    },
    anchor_spl::token::{
        spl_token::state::{Account as SplTokenAccount, AccountState, Mint as SplMint},
        ID as TOKEN_PROGRAM_ID,
    },
    litesvm::LiteSVM,
    solana_keypair::Keypair,
    solana_message::{Message, VersionedMessage},
    solana_signer::Signer,
    solana_transaction::versioned::VersionedTransaction,
};

/// The `.so` must match the feature flavor under test: legacy tests only run
/// with `legacy-execute` (built into target/deploy-test-legacy); the production
/// suite runs against the featureless target/deploy-test-prod artifact.
#[cfg(feature = "legacy-execute")]
const SO: &[u8] = include_bytes!("../../../target/deploy-test-legacy/gripmint_vault.so");
#[cfg(not(feature = "legacy-execute"))]
const SO: &[u8] = include_bytes!("../../../target/deploy-test-prod/gripmint_vault.so");

fn send(
    svm: &mut LiteSVM,
    payer: &Keypair,
    ixs: Vec<Instruction>,
) -> litesvm::types::TransactionResult {
    let blockhash = svm.latest_blockhash();
    let msg = Message::new_with_blockhash(&ixs, Some(&payer.pubkey()), &blockhash);
    let tx = VersionedTransaction::try_new(VersionedMessage::Legacy(msg), &[payer]).unwrap();
    svm.send_transaction(tx)
}

fn setup_with_rules(
    daily_loss_bps: u16,
    max_position_bps: u16,
) -> (LiteSVM, Pubkey, Keypair, Keypair, Pubkey) {
    let program_id = gripmint_vault::id();
    let owner = Keypair::new();
    let session = Keypair::new();
    let (vault, _) = Pubkey::find_program_address(
        &[
            gripmint_vault::constants::VAULT_SEED,
            owner.pubkey().as_ref(),
        ],
        &program_id,
    );
    let (vault_auth, _) = Pubkey::find_program_address(
        &[gripmint_vault::constants::VAULT_AUTH_SEED, vault.as_ref()],
        &program_id,
    );
    let mut svm = LiteSVM::new();
    svm.add_program(program_id, SO).unwrap();
    svm.airdrop(&owner.pubkey(), 2_000_000_000).unwrap();
    svm.airdrop(&session.pubkey(), 1_000_000_000).unwrap();
    let rules = gripmint_vault::instructions::VaultRules {
        daily_loss_bps,
        max_position_bps,
        cooldown_secs: 0,
        allowed_programs: vec![system_program::ID],
    };
    let init_ix = Instruction::new_with_bytes(
        program_id,
        &gripmint_vault::instruction::InitializeVault { rules }.data(),
        gripmint_vault::accounts::InitializeVault {
            owner: owner.pubkey(),
            vault,
            vault_authority: vault_auth,
            system_program: system_program::ID,
        }
        .to_account_metas(None),
    );
    assert!(send(&mut svm, &owner, vec![init_ix]).is_ok());
    let del_ix = Instruction::new_with_bytes(
        program_id,
        &gripmint_vault::instruction::DelegateSession {
            session_key: session.pubkey(),
            expires_at: 0,
            can_rebalance: true,
        }
        .data(),
        gripmint_vault::accounts::DelegateSession {
            owner: owner.pubkey(),
            vault,
        }
        .to_account_metas(None),
    );
    assert!(send(&mut svm, &owner, vec![del_ix]).is_ok());
    (svm, program_id, owner, session, vault)
}

#[cfg(feature = "legacy-execute")]
#[test]
fn rejects_unauthorized_program() {
    let (mut svm, program_id, _owner, session, vault) = setup_with_rules(300, 5000);
    let action = gripmint_vault::instructions::StrategyAction {
        target_program: Pubkey::new_unique(),
        amount: 100,
        current_equity: 1000,
        expected_out_amount: 100,
    };
    let ix = Instruction::new_with_bytes(
        program_id,
        &gripmint_vault::instruction::ExecuteStrategy { action }.data(),
        gripmint_vault::accounts::ExecuteStrategy {
            session: session.pubkey(),
            vault,
        }
        .to_account_metas(None),
    );
    assert!(send(&mut svm, &session, vec![ix]).is_err());
}

#[cfg(feature = "legacy-execute")]
#[test]
fn rejects_position_limit() {
    let (mut svm, program_id, _owner, session, vault) = setup_with_rules(1000, 2000);
    let too_big = gripmint_vault::instructions::StrategyAction {
        target_program: system_program::ID,
        amount: 250,
        current_equity: 1000,
        expected_out_amount: 0,
    };
    let ix = Instruction::new_with_bytes(
        program_id,
        &gripmint_vault::instruction::ExecuteStrategy { action: too_big }.data(),
        gripmint_vault::accounts::ExecuteStrategy {
            session: session.pubkey(),
            vault,
        }
        .to_account_metas(None),
    );
    assert!(send(&mut svm, &session, vec![ix]).is_err());
}

#[cfg(feature = "legacy-execute")]
#[test]
fn rejects_daily_loss() {
    let (mut svm, program_id, _owner, session, vault) = setup_with_rules(0, 5000);
    let seed = gripmint_vault::instructions::StrategyAction {
        target_program: system_program::ID,
        amount: 10,
        current_equity: 1000,
        expected_out_amount: 0,
    };
    let ix = Instruction::new_with_bytes(
        program_id,
        &gripmint_vault::instruction::ExecuteStrategy { action: seed }.data(),
        gripmint_vault::accounts::ExecuteStrategy {
            session: session.pubkey(),
            vault,
        }
        .to_account_metas(None),
    );
    assert!(send(&mut svm, &session, vec![ix]).is_ok());
    let loss = gripmint_vault::instructions::StrategyAction {
        target_program: system_program::ID,
        amount: 10,
        current_equity: 999,
        expected_out_amount: 0,
    };
    let ix = Instruction::new_with_bytes(
        program_id,
        &gripmint_vault::instruction::ExecuteStrategy { action: loss }.data(),
        gripmint_vault::accounts::ExecuteStrategy {
            session: session.pubkey(),
            vault,
        }
        .to_account_metas(None),
    );
    let res = send(&mut svm, &session, vec![ix]);
    assert!(res.is_err(), "expected daily loss fail, got {:?}", res);
}

#[cfg(feature = "legacy-execute")]
#[test]
fn rejects_expired_session() {
    let (mut svm, program_id, owner, session, vault) = setup_with_rules(1000, 5000);
    let mut clock = svm.get_sysvar::<anchor_lang::solana_program::clock::Clock>();
    let now = clock.unix_timestamp;
    let del_ix = Instruction::new_with_bytes(
        program_id,
        &gripmint_vault::instruction::DelegateSession {
            session_key: session.pubkey(),
            expires_at: now + 10,
            can_rebalance: true,
        }
        .data(),
        gripmint_vault::accounts::DelegateSession {
            owner: owner.pubkey(),
            vault,
        }
        .to_account_metas(None),
    );
    assert!(send(&mut svm, &owner, vec![del_ix]).is_ok());
    clock.unix_timestamp = now + 20;
    svm.set_sysvar(&clock);
    let action = gripmint_vault::instructions::StrategyAction {
        target_program: system_program::ID,
        amount: 10,
        current_equity: 1000,
        expected_out_amount: 0,
    };
    let ix = Instruction::new_with_bytes(
        program_id,
        &gripmint_vault::instruction::ExecuteStrategy { action }.data(),
        gripmint_vault::accounts::ExecuteStrategy {
            session: session.pubkey(),
            vault,
        }
        .to_account_metas(None),
    );
    assert!(send(&mut svm, &session, vec![ix]).is_err());
}

#[cfg(feature = "legacy-execute")]
#[test]
fn rejects_cooldown() {
    let (mut svm, program_id, _owner, session, vault) = {
        let program_id = gripmint_vault::id();
        let owner = Keypair::new();
        let session = Keypair::new();
        let (vault, _) = Pubkey::find_program_address(
            &[
                gripmint_vault::constants::VAULT_SEED,
                owner.pubkey().as_ref(),
            ],
            &program_id,
        );
        let (vault_auth, _) = Pubkey::find_program_address(
            &[gripmint_vault::constants::VAULT_AUTH_SEED, vault.as_ref()],
            &program_id,
        );
        let mut svm = LiteSVM::new();
        svm.add_program(program_id, SO).unwrap();
        svm.airdrop(&owner.pubkey(), 2_000_000_000).unwrap();
        svm.airdrop(&session.pubkey(), 1_000_000_000).unwrap();
        let rules = gripmint_vault::instructions::VaultRules {
            daily_loss_bps: 1000,
            max_position_bps: 5000,
            cooldown_secs: 60,
            allowed_programs: vec![system_program::ID],
        };
        let init_ix = Instruction::new_with_bytes(
            program_id,
            &gripmint_vault::instruction::InitializeVault { rules }.data(),
            gripmint_vault::accounts::InitializeVault {
                owner: owner.pubkey(),
                vault,
                vault_authority: vault_auth,
                system_program: system_program::ID,
            }
            .to_account_metas(None),
        );
        assert!(send(&mut svm, &owner, vec![init_ix]).is_ok());
        let del_ix = Instruction::new_with_bytes(
            program_id,
            &gripmint_vault::instruction::DelegateSession {
                session_key: session.pubkey(),
                expires_at: 0,
                can_rebalance: true,
            }
            .data(),
            gripmint_vault::accounts::DelegateSession {
                owner: owner.pubkey(),
                vault,
            }
            .to_account_metas(None),
        );
        assert!(send(&mut svm, &owner, vec![del_ix]).is_ok());
        (svm, program_id, owner, session, vault)
    };
    let action = gripmint_vault::instructions::StrategyAction {
        target_program: system_program::ID,
        amount: 10,
        current_equity: 1000,
        expected_out_amount: 0,
    };
    let ix = Instruction::new_with_bytes(
        program_id,
        &gripmint_vault::instruction::ExecuteStrategy {
            action: action.clone(),
        }
        .data(),
        gripmint_vault::accounts::ExecuteStrategy {
            session: session.pubkey(),
            vault,
        }
        .to_account_metas(None),
    );
    assert!(send(&mut svm, &session, vec![ix]).is_ok());
    let ix2 = Instruction::new_with_bytes(
        program_id,
        &gripmint_vault::instruction::ExecuteStrategy { action }.data(),
        gripmint_vault::accounts::ExecuteStrategy {
            session: session.pubkey(),
            vault,
        }
        .to_account_metas(None),
    );
    assert!(send(&mut svm, &session, vec![ix2]).is_err());
}

#[test]
fn verified_equity_uses_conservative_oracle_bound() {
    use gripmint_vault::instructions::execute_strategy_v2::{
        verified_equity_e6, wsol_value_e6,
    };

    // $150.00 SOL with exponent -8 and 0.10 confidence -> conservative $149.80.
    let spot = 150_0000_0000_i64;
    let conf = 10_000_000_i64;
    let conservative = spot - 2 * conf;
    // 100 USDC (6dp) + 2 SOL (9dp) -> $100 + 2 * $149.80 = $399.60.
    assert_eq!(
        verified_equity_e6(100_000_000, 2_000_000_000, conservative, -8).unwrap(),
        399_600_000
    );

    // A Pyth exponent of -8 normalizes exactly to USDC 6dp.
    assert_eq!(
        wsol_value_e6(1_000_000_000, 150_0000_0000, -8),
        Some(150_000_000)
    );
    // Positive exponents overflow closed u128 math rather than wrapping.
    assert_eq!(wsol_value_e6(2_000_000_000, spot, 30), None);
}

#[test]
fn set_assets_pins_configuration() {
    let (mut svm, program_id, owner, _session, vault) = setup_with_rules(300, 5000);
    let (vault_assets, _) = Pubkey::find_program_address(
        &[gripmint_vault::constants::ASSET_SEED, vault.as_ref()],
        &program_id,
    );
    let config = gripmint_vault::instructions::VaultAssetConfig {
        usdc_mint: Pubkey::new_unique(),
        wsol_mint: Pubkey::new_unique(),
        usdc_account: Pubkey::new_unique(),
        wsol_account: Pubkey::new_unique(),
        sol_feed_id: [7u8; 32],
        max_oracle_age_sec: 30,
        max_conf_bps: 200,
    };
    let ix = Instruction::new_with_bytes(
        program_id,
        &gripmint_vault::instruction::SetAssets {
            config: config.clone(),
        }
        .data(),
        gripmint_vault::accounts::SetAssets {
            owner: owner.pubkey(),
            vault,
            vault_assets,
            system_program: system_program::ID,
        }
        .to_account_metas(None),
    );
    assert!(send(&mut svm, &owner, vec![ix]).is_ok());
    let account = svm.get_account(&vault_assets).unwrap();
    let mut data: &[u8] = &account.data;
    let stored = gripmint_vault::state::VaultAssets::try_deserialize(&mut data).unwrap();
    assert_eq!(stored.vault, vault);
    assert_eq!(stored.usdc_mint, config.usdc_mint);
    assert_eq!(stored.wsol_account, config.wsol_account);
    assert_eq!(stored.sol_feed_id, [7u8; 32]);
    assert_eq!(stored.max_conf_bps, 200);
    assert!(stored.is_configured());
}

/// Production build (no `legacy-execute` feature): the legacy path must abort
/// with `LegacyPathDisabled` (error index 19 -> 6000 + 19 = 6019) before any
/// guardrail logic runs, even for a fully valid session/whitelist/cooldown setup.
#[cfg(not(feature = "legacy-execute"))]
#[test]
fn legacy_execute_disabled() {
    let (mut svm, program_id, _owner, session, vault) = setup_with_rules(300, 5000);
    let action = gripmint_vault::instructions::StrategyAction {
        target_program: system_program::ID,
        amount: 10,
        current_equity: 1000,
        expected_out_amount: 0,
    };
    let ix = Instruction::new_with_bytes(
        program_id,
        &gripmint_vault::instruction::ExecuteStrategy { action }.data(),
        gripmint_vault::accounts::ExecuteStrategy {
            session: session.pubkey(),
            vault,
        }
        .to_account_metas(None),
    );
    let res = send(&mut svm, &session, vec![ix]);
    let err = res.expect_err("legacy execute must be rejected in production builds");
    let msg = format!("{err:?}");
    let expected = anchor_lang::error::ERROR_CODE_OFFSET
        + gripmint_vault::error::GripMintError::LegacyPathDisabled as u32;
    assert!(
        msg.contains(&format!("Custom({expected})")),
        "expected LegacyPathDisabled (Custom({expected})), got: {msg}"
    );
}

#[test]
fn rules_validation_rejects_permissive_or_malformed_bundles() {
    use gripmint_vault::instructions::initialize_vault::VaultRules;
    use gripmint_vault::validation::{validate_rules, MAX_COOLDOWN_SECS};

    let valid = VaultRules {
        daily_loss_bps: 300,
        max_position_bps: 2500,
        cooldown_secs: 60,
        allowed_programs: vec![system_program::ID],
    };
    assert!(validate_rules(&valid).is_ok());
    assert!(validate_rules(&VaultRules { daily_loss_bps: 10_001, ..valid.clone() }).is_err());
    assert!(validate_rules(&VaultRules { max_position_bps: 0, ..valid.clone() }).is_err());
    assert!(validate_rules(&VaultRules { max_position_bps: 10_001, ..valid.clone() }).is_err());
    assert!(validate_rules(&VaultRules { cooldown_secs: -1, ..valid.clone() }).is_err());
    assert!(validate_rules(&VaultRules { cooldown_secs: MAX_COOLDOWN_SECS + 1, ..valid.clone() }).is_err());
    assert!(validate_rules(&VaultRules { allowed_programs: vec![], ..valid.clone() }).is_err());
    assert!(validate_rules(&VaultRules { allowed_programs: vec![system_program::ID, system_program::ID], ..valid.clone() }).is_err());
}

#[test]
fn session_expiry_is_bounded() {
    use gripmint_vault::validation::{
        effective_session_expiry, DEFAULT_SESSION_TTL_SECS, MAX_SESSION_TTL_SECS,
    };

    let now = 1_000_000;
    assert_eq!(
        effective_session_expiry(now, 0).unwrap(),
        now + DEFAULT_SESSION_TTL_SECS
    );
    assert_eq!(effective_session_expiry(now, now + 100).unwrap(), now + 100);
    assert!(effective_session_expiry(now, now).is_err());
    assert!(effective_session_expiry(now, now - 1).is_err());
    assert!(effective_session_expiry(now, now + MAX_SESSION_TTL_SECS + 1).is_err());
}

#[test]
fn decision_and_destination_guards() {
    use gripmint_vault::validation::{destination_allowed, validate_decision_for_transfer};

    let hash = [7u8; 32];
    assert!(validate_decision_for_transfer(&hash, &hash, true).is_ok());
    assert!(validate_decision_for_transfer(&hash, &hash, false).is_err());
    assert!(validate_decision_for_transfer(&[0u8; 32], &hash, true).is_err());
    assert!(validate_decision_for_transfer(&hash, &[8u8; 32], true).is_err());
    assert!(validate_decision_for_transfer(&hash, &[0u8; 32], true).is_err());

    let owner = Pubkey::new_unique();
    let attacker = Pubkey::new_unique();
    let dest = Pubkey::new_unique();
    let usdc = Pubkey::new_unique();
    let wsol = Pubkey::new_unique();
    assert!(destination_allowed(owner, owner, dest, usdc, wsol));
    assert!(destination_allowed(owner, Pubkey::new_unique(), usdc, usdc, wsol));
    assert!(destination_allowed(owner, Pubkey::new_unique(), wsol, usdc, wsol));
    assert!(!destination_allowed(owner, attacker, dest, usdc, wsol));
}

#[test]
fn initialize_rejects_invalid_rules() {
    let program_id = gripmint_vault::id();
    let owner = Keypair::new();
    let (vault, _) = Pubkey::find_program_address(
        &[gripmint_vault::constants::VAULT_SEED, owner.pubkey().as_ref()],
        &program_id,
    );
    let (vault_auth, _) = Pubkey::find_program_address(
        &[gripmint_vault::constants::VAULT_AUTH_SEED, vault.as_ref()],
        &program_id,
    );
    let mut svm = LiteSVM::new();
    svm.add_program(program_id, SO).unwrap();
    svm.airdrop(&owner.pubkey(), 2_000_000_000).unwrap();

    let bad_rules = gripmint_vault::instructions::VaultRules {
        daily_loss_bps: 300,
        max_position_bps: 0,
        cooldown_secs: 0,
        allowed_programs: vec![system_program::ID],
    };
    let ix = Instruction::new_with_bytes(
        program_id,
        &gripmint_vault::instruction::InitializeVault { rules: bad_rules }.data(),
        gripmint_vault::accounts::InitializeVault {
            owner: owner.pubkey(),
            vault,
            vault_authority: vault_auth,
            system_program: system_program::ID,
        }
        .to_account_metas(None),
    );
    assert!(send(&mut svm, &owner, vec![ix]).is_err());
}

#[test]
fn delegate_session_rejects_bad_keys_and_expiries() {
    use gripmint_vault::validation::MAX_SESSION_TTL_SECS;

    let (mut svm, program_id, owner, _session, vault) = setup_with_rules(300, 5000);
    let now = svm
        .get_sysvar::<anchor_lang::solana_program::clock::Clock>()
        .unix_timestamp;

    let delegate = |key: Pubkey, expires_at: i64| {
        Instruction::new_with_bytes(
            program_id,
            &gripmint_vault::instruction::DelegateSession {
                session_key: key,
                expires_at,
                can_rebalance: true,
            }
            .data(),
            gripmint_vault::accounts::DelegateSession {
                owner: owner.pubkey(),
                vault,
            }
            .to_account_metas(None),
        )
    };

    assert!(send(&mut svm, &owner, vec![delegate(Pubkey::default(), now + 60)]).is_err());
    assert!(send(&mut svm, &owner, vec![delegate(Pubkey::new_unique(), now - 1)]).is_err());
    assert!(send(&mut svm, &owner, vec![delegate(Pubkey::new_unique(), now + MAX_SESSION_TTL_SECS + 1)]).is_err());

    let fresh = Keypair::new();
    assert!(send(&mut svm, &owner, vec![delegate(fresh.pubkey(), 0)]).is_ok());
    let account = svm.get_account(&vault).unwrap();
    let mut data: &[u8] = &account.data;
    let stored = gripmint_vault::state::Vault::try_deserialize(&mut data).unwrap();
    assert_eq!(stored.session_key, fresh.pubkey());
    assert!(stored.session_expires_at > now);
}

#[test]
fn set_assets_rejects_loose_oracle_bounds() {
    let (mut svm, program_id, owner, _session, vault) = setup_with_rules(300, 5000);
    let (vault_assets, _) = Pubkey::find_program_address(
        &[gripmint_vault::constants::ASSET_SEED, vault.as_ref()],
        &program_id,
    );
    let base = gripmint_vault::instructions::VaultAssetConfig {
        usdc_mint: Pubkey::new_unique(),
        wsol_mint: Pubkey::new_unique(),
        usdc_account: Pubkey::new_unique(),
        wsol_account: Pubkey::new_unique(),
        sol_feed_id: [7u8; 32],
        max_oracle_age_sec: 30,
        max_conf_bps: 200,
    };
    let set_assets = |config: gripmint_vault::instructions::VaultAssetConfig| {
        Instruction::new_with_bytes(
            program_id,
            &gripmint_vault::instruction::SetAssets { config }.data(),
            gripmint_vault::accounts::SetAssets {
                owner: owner.pubkey(),
                vault,
                vault_assets,
                system_program: system_program::ID,
            }
            .to_account_metas(None),
        )
    };

    assert!(send(&mut svm, &owner, vec![set_assets(gripmint_vault::instructions::VaultAssetConfig { max_oracle_age_sec: 0, ..base.clone() })]).is_err());
    assert!(send(&mut svm, &owner, vec![set_assets(gripmint_vault::instructions::VaultAssetConfig { max_oracle_age_sec: 61, ..base.clone() })]).is_err());
    assert!(send(&mut svm, &owner, vec![set_assets(gripmint_vault::instructions::VaultAssetConfig { max_conf_bps: 0, ..base.clone() })]).is_err());
    assert!(send(&mut svm, &owner, vec![set_assets(gripmint_vault::instructions::VaultAssetConfig { max_conf_bps: 201, ..base.clone() })]).is_err());
    assert!(send(&mut svm, &owner, vec![set_assets(base)]).is_ok());
}

struct V2Fixture {
    svm: LiteSVM,
    program_id: Pubkey,
    owner: Keypair,
    session: Keypair,
    vault: Pubkey,
    vault_auth: Pubkey,
    vault_assets: Pubkey,
    usdc_mint: Pubkey,
    wsol_mint: Pubkey,
    vault_usdc: Pubkey,
    vault_wsol: Pubkey,
    destination_usdc: Pubkey,
    price_update: Pubkey,
}

fn put_account(svm: &mut LiteSVM, key: Pubkey, owner: Pubkey, data: Vec<u8>) {
    let mut account = svm.get_account(&system_program::ID).unwrap();
    account.lamports = 10_000_000;
    account.owner = owner;
    account.data = data;
    account.executable = false;
    svm.set_account(key, account).unwrap();
}

fn mint_data(decimals: u8, supply: u64) -> Vec<u8> {
    let mint = SplMint {
        mint_authority: COption::None,
        supply,
        decimals,
        is_initialized: true,
        freeze_authority: COption::None,
    };
    let mut data = vec![0u8; SplMint::LEN];
    SplMint::pack(mint, &mut data).unwrap();
    data
}

fn token_account_data(mint: Pubkey, owner: Pubkey, amount: u64) -> Vec<u8> {
    let account = SplTokenAccount {
        mint,
        owner,
        amount,
        delegate: COption::None,
        state: AccountState::Initialized,
        is_native: COption::None,
        delegated_amount: 0,
        close_authority: COption::None,
    };
    let mut data = vec![0u8; SplTokenAccount::LEN];
    SplTokenAccount::pack(account, &mut data).unwrap();
    data
}

fn token_balance(svm: &LiteSVM, key: Pubkey) -> u64 {
    SplTokenAccount::unpack(&svm.get_account(&key).unwrap().data)
        .unwrap()
        .amount
}

fn token_delegate(svm: &LiteSVM, key: Pubkey) -> COption<Pubkey> {
    SplTokenAccount::unpack(&svm.get_account(&key).unwrap().data)
        .unwrap()
        .delegate
}

fn token_owner(svm: &LiteSVM, key: Pubkey) -> Pubkey {
    SplTokenAccount::unpack(&svm.get_account(&key).unwrap().data)
        .unwrap()
        .owner
}

fn price_update_data(
    feed_id: [u8; 32],
    price: i64,
    conf: u64,
    exponent: i32,
    publish_time: i64,
) -> Vec<u8> {
    use pyth_solana_receiver_sdk::price_update::PriceUpdateV2;

    let mut data = Vec::with_capacity(PriceUpdateV2::LEN);
    data.extend_from_slice(PriceUpdateV2::DISCRIMINATOR);
    data.extend_from_slice(Pubkey::new_unique().as_ref());
    data.push(1); // VerificationLevel::Full
    data.extend_from_slice(&feed_id);
    data.extend_from_slice(&price.to_le_bytes());
    data.extend_from_slice(&conf.to_le_bytes());
    data.extend_from_slice(&exponent.to_le_bytes());
    data.extend_from_slice(&publish_time.to_le_bytes());
    data.extend_from_slice(&(publish_time - 1).to_le_bytes());
    data.extend_from_slice(&price.to_le_bytes());
    data.extend_from_slice(&conf.to_le_bytes());
    data.extend_from_slice(&0u64.to_le_bytes());
    data
}

fn setup_v2_fixture(daily_loss_bps: u16, max_position_bps: u16) -> V2Fixture {
    let program_id = gripmint_vault::id();
    let owner = Keypair::new();
    let session = Keypair::new();
    let vault = Pubkey::find_program_address(
        &[gripmint_vault::constants::VAULT_SEED, owner.pubkey().as_ref()],
        &program_id,
    )
    .0;
    let vault_auth = Pubkey::find_program_address(
        &[gripmint_vault::constants::VAULT_AUTH_SEED, vault.as_ref()],
        &program_id,
    )
    .0;
    let vault_assets = Pubkey::find_program_address(
        &[gripmint_vault::constants::ASSET_SEED, vault.as_ref()],
        &program_id,
    )
    .0;

    let usdc_mint = Pubkey::new_unique();
    let wsol_mint = Pubkey::new_unique();
    let vault_usdc = Pubkey::new_unique();
    let vault_wsol = Pubkey::new_unique();
    let destination_usdc = Pubkey::new_unique();
    let feed_id = [9u8; 32];
    let price_update = Pubkey::new_unique();

    let mut svm = LiteSVM::new();
    svm.add_program(program_id, SO).unwrap();
    svm.airdrop(&owner.pubkey(), 5_000_000_000).unwrap();
    svm.airdrop(&session.pubkey(), 2_000_000_000).unwrap();
    let mut clock: Clock = svm.get_sysvar();
    if clock.unix_timestamp == 0 {
        clock.unix_timestamp = 1_700_000_000;
    }
    let now = clock.unix_timestamp;
    svm.set_sysvar(&clock);

    let rules = gripmint_vault::instructions::VaultRules {
        daily_loss_bps,
        max_position_bps,
        cooldown_secs: 0,
        allowed_programs: vec![system_program::ID, TOKEN_PROGRAM_ID],
    };
    let init_ix = Instruction::new_with_bytes(
        program_id,
        &gripmint_vault::instruction::InitializeVault { rules }.data(),
        gripmint_vault::accounts::InitializeVault {
            owner: owner.pubkey(),
            vault,
            vault_authority: vault_auth,
            system_program: system_program::ID,
        }
        .to_account_metas(None),
    );
    assert!(send(&mut svm, &owner, vec![init_ix]).is_ok());

    let del_ix = Instruction::new_with_bytes(
        program_id,
        &gripmint_vault::instruction::DelegateSession {
            session_key: session.pubkey(),
            expires_at: 0,
            can_rebalance: true,
        }
        .data(),
        gripmint_vault::accounts::DelegateSession {
            owner: owner.pubkey(),
            vault,
        }
        .to_account_metas(None),
    );
    assert!(send(&mut svm, &owner, vec![del_ix]).is_ok());

    put_account(&mut svm, usdc_mint, TOKEN_PROGRAM_ID, mint_data(6, 1_000_000_000_000));
    put_account(&mut svm, wsol_mint, TOKEN_PROGRAM_ID, mint_data(9, 1_000_000_000_000));
    put_account(
        &mut svm,
        vault_usdc,
        TOKEN_PROGRAM_ID,
        token_account_data(usdc_mint, vault_auth, 1_000_000_000),
    );
    put_account(
        &mut svm,
        vault_wsol,
        TOKEN_PROGRAM_ID,
        token_account_data(wsol_mint, vault_auth, 2_000_000_000),
    );
    put_account(
        &mut svm,
        destination_usdc,
        TOKEN_PROGRAM_ID,
        token_account_data(usdc_mint, owner.pubkey(), 0),
    );

    let config = gripmint_vault::instructions::VaultAssetConfig {
        usdc_mint,
        wsol_mint,
        usdc_account: vault_usdc,
        wsol_account: vault_wsol,
        sol_feed_id: feed_id,
        max_oracle_age_sec: 30,
        max_conf_bps: 200,
    };
    let set_assets_ix = Instruction::new_with_bytes(
        program_id,
        &gripmint_vault::instruction::SetAssets { config }.data(),
        gripmint_vault::accounts::SetAssets {
            owner: owner.pubkey(),
            vault,
            vault_assets,
            system_program: system_program::ID,
        }
        .to_account_metas(None),
    );
    assert!(send(&mut svm, &owner, vec![set_assets_ix]).is_ok());

    put_account(
        &mut svm,
        price_update,
        pyth_solana_receiver_sdk::ID,
        price_update_data(feed_id, 150_0000_0000, 10_000_000, -8, now),
    );

    V2Fixture {
        svm,
        program_id,
        owner,
        session,
        vault,
        vault_auth,
        vault_assets,
        usdc_mint,
        wsol_mint,
        vault_usdc,
        vault_wsol,
        destination_usdc,
        price_update,
    }
}

fn strategy_params(
    amount_in: u64,
    decision_hash: [u8; 32],
    execute_via_cpi: bool,
    ix_data: Vec<u8>,
    asset: gripmint_vault::instructions::StrategyAsset,
) -> gripmint_vault::instructions::StrategyParamsV2 {
    gripmint_vault::instructions::StrategyParamsV2 {
        target_program: TOKEN_PROGRAM_ID,
        amount_in,
        decision_hash,
        asset,
        execute_via_cpi,
        ix_data,
    }
}

fn execute_v2_ix(
    fixture: &V2Fixture,
    params: gripmint_vault::instructions::StrategyParamsV2,
    remaining: Vec<anchor_lang::solana_program::instruction::AccountMeta>,
) -> Instruction {
    let mut accounts = gripmint_vault::accounts::ExecuteStrategyV2 {
        session: fixture.session.pubkey(),
        vault: fixture.vault,
        vault_authority: fixture.vault_auth,
        vault_assets: fixture.vault_assets,
        usdc_mint: fixture.usdc_mint,
        wsol_mint: fixture.wsol_mint,
        vault_usdc: fixture.vault_usdc,
        vault_wsol: fixture.vault_wsol,
        price_update: fixture.price_update,
    }
    .to_account_metas(None);
    accounts.extend(remaining);
    Instruction::new_with_bytes(
        fixture.program_id,
        &gripmint_vault::instruction::ExecuteStrategyV2 { params }.data(),
        accounts,
    )
}

fn usdc_transfer_cpi_from(
    fixture: &V2Fixture,
    source: Pubkey,
    amount: u64,
) -> (
    Vec<u8>,
    Vec<anchor_lang::solana_program::instruction::AccountMeta>,
) {
    use anchor_lang::solana_program::instruction::AccountMeta;

    let ix = anchor_spl::token::spl_token::instruction::transfer_checked(
        &TOKEN_PROGRAM_ID,
        &source,
        &fixture.usdc_mint,
        &fixture.destination_usdc,
        &fixture.vault_auth,
        &[],
        amount,
        6,
    )
    .unwrap();
    let mut metas: Vec<AccountMeta> = ix
        .accounts
        .into_iter()
        .map(|m| AccountMeta {
            pubkey: m.pubkey,
            is_signer: false,
            is_writable: m.is_writable,
        })
        .collect();
    metas.push(AccountMeta::new_readonly(TOKEN_PROGRAM_ID, false));
    (ix.data, metas)
}

fn usdc_transfer_cpi(
    fixture: &V2Fixture,
    amount: u64,
) -> (
    Vec<u8>,
    Vec<anchor_lang::solana_program::instruction::AccountMeta>,
) {
    usdc_transfer_cpi_from(fixture, fixture.vault_usdc, amount)
}

fn approve_cpi(
    fixture: &V2Fixture,
    delegate: Pubkey,
    amount: u64,
) -> (
    Vec<u8>,
    Vec<anchor_lang::solana_program::instruction::AccountMeta>,
) {
    use anchor_lang::solana_program::instruction::AccountMeta;

    let ix = anchor_spl::token::spl_token::instruction::approve(
        &TOKEN_PROGRAM_ID,
        &fixture.vault_usdc,
        &delegate,
        &fixture.vault_auth,
        &[],
        amount,
    )
    .unwrap();
    let mut metas: Vec<AccountMeta> = ix
        .accounts
        .into_iter()
        .map(|m| AccountMeta {
            pubkey: m.pubkey,
            is_signer: false,
            is_writable: m.is_writable,
        })
        .collect();
    metas.push(AccountMeta::new_readonly(TOKEN_PROGRAM_ID, false));
    (ix.data, metas)
}

fn set_owner_cpi(
    fixture: &V2Fixture,
    new_owner: Pubkey,
) -> (
    Vec<u8>,
    Vec<anchor_lang::solana_program::instruction::AccountMeta>,
) {
    use anchor_lang::solana_program::instruction::AccountMeta;
    use anchor_spl::token::spl_token::instruction::AuthorityType;

    let ix = anchor_spl::token::spl_token::instruction::set_authority(
        &TOKEN_PROGRAM_ID,
        &fixture.vault_usdc,
        Some(&new_owner),
        AuthorityType::AccountOwner,
        &fixture.vault_auth,
        &[],
    )
    .unwrap();
    let mut metas: Vec<AccountMeta> = ix
        .accounts
        .into_iter()
        .map(|m| AccountMeta {
            pubkey: m.pubkey,
            is_signer: false,
            is_writable: m.is_writable,
        })
        .collect();
    metas.push(AccountMeta::new_readonly(TOKEN_PROGRAM_ID, false));
    (ix.data, metas)
}

fn read_assets(fixture: &V2Fixture) -> gripmint_vault::state::VaultAssets {
    let account = fixture.svm.get_account(&fixture.vault_assets).unwrap();
    let mut data: &[u8] = &account.data;
    gripmint_vault::state::VaultAssets::try_deserialize(&mut data).unwrap()
}

fn read_vault(fixture: &V2Fixture) -> gripmint_vault::state::Vault {
    let account = fixture.svm.get_account(&fixture.vault).unwrap();
    let mut data: &[u8] = &account.data;
    gripmint_vault::state::Vault::try_deserialize(&mut data).unwrap()
}

#[test]
fn execute_v2_cpi_moves_funds_and_checks_post_delta() {
    use gripmint_vault::instructions::StrategyAsset;

    let mut fixture = setup_v2_fixture(300, 5000);
    let amount: u64 = 10_000_000;
    let hash = [3u8; 32];
    let (ix_data, remaining) = usdc_transfer_cpi(&fixture, amount);
    let before_usdc = token_balance(&fixture.svm, fixture.vault_usdc);
    let before_dest = token_balance(&fixture.svm, fixture.destination_usdc);

    let params = strategy_params(amount, hash, true, ix_data, StrategyAsset::Usdc);
    let ix = execute_v2_ix(&fixture, params, remaining);
    let result = send(&mut fixture.svm, &fixture.session, vec![ix]);
    assert!(result.is_ok(), "CPI execution failed: {result:?}");

    assert_eq!(token_balance(&fixture.svm, fixture.vault_usdc), before_usdc - amount);
    assert_eq!(token_balance(&fixture.svm, fixture.destination_usdc), before_dest + amount);

    let assets = read_assets(&fixture);
    assert_eq!(assets.last_decision_hash, hash);
    assert!(!assets.last_decision_pending);
    assert!(assets.day_start_equity_e6 > 0);
    assert!(read_vault(&fixture).last_action_ts > 0);

    let replay = strategy_params(amount, hash, true, vec![], StrategyAsset::Usdc);
    let replay_ix = execute_v2_ix(&fixture, replay, Vec::new());
    assert!(send(&mut fixture.svm, &fixture.session, vec![replay_ix]).is_err());
}

#[test]
fn execute_v2_cpi_rejects_loss_beyond_daily_budget() {
    use gripmint_vault::instructions::StrategyAsset;

    let mut fixture = setup_v2_fixture(100, 5000);
    let amount: u64 = 100_000_000;
    let (ix_data, remaining) = usdc_transfer_cpi(&fixture, amount);
    let before_usdc = token_balance(&fixture.svm, fixture.vault_usdc);
    let before_dest = token_balance(&fixture.svm, fixture.destination_usdc);

    let params = strategy_params(amount, [4u8; 32], true, ix_data, StrategyAsset::Usdc);
    let ix = execute_v2_ix(&fixture, params, remaining);
    let result = send(&mut fixture.svm, &fixture.session, vec![ix]);
    assert!(result.is_err(), "lossy CPI should have been rejected");

    assert_eq!(token_balance(&fixture.svm, fixture.vault_usdc), before_usdc);
    assert_eq!(token_balance(&fixture.svm, fixture.destination_usdc), before_dest);
    let assets = read_assets(&fixture);
    assert_eq!(assets.last_decision_hash, [0u8; 32]);
    assert!(!assets.last_decision_pending);
}

#[test]
fn execute_v2_cpi_rejects_spend_above_amount_in() {
    use gripmint_vault::instructions::StrategyAsset;

    let mut fixture = setup_v2_fixture(300, 5000);
    let cpi_amount: u64 = 10_000_000;
    let amount_in: u64 = 1_000_000;
    let (ix_data, remaining) = usdc_transfer_cpi(&fixture, cpi_amount);
    let before_usdc = token_balance(&fixture.svm, fixture.vault_usdc);
    let before_dest = token_balance(&fixture.svm, fixture.destination_usdc);

    let params = strategy_params(amount_in, [6u8; 32], true, ix_data, StrategyAsset::Usdc);
    let ix = execute_v2_ix(&fixture, params, remaining);
    let result = send(&mut fixture.svm, &fixture.session, vec![ix]);
    assert!(result.is_err(), "CPI spending more than amount_in must fail");

    assert_eq!(token_balance(&fixture.svm, fixture.vault_usdc), before_usdc);
    assert_eq!(token_balance(&fixture.svm, fixture.destination_usdc), before_dest);
}

#[test]
fn execute_v2_cpi_rejects_unpinned_vault_token_account() {
    use gripmint_vault::instructions::StrategyAsset;

    let mut fixture = setup_v2_fixture(300, 5000);
    let side_usdc = Pubkey::new_unique();
    put_account(
        &mut fixture.svm,
        side_usdc,
        TOKEN_PROGRAM_ID,
        token_account_data(fixture.usdc_mint, fixture.vault_auth, 50_000_000),
    );
    let (ix_data, remaining) = usdc_transfer_cpi_from(&fixture, side_usdc, 10_000_000);

    let params = strategy_params(10_000_000, [7u8; 32], true, ix_data, StrategyAsset::Usdc);
    let ix = execute_v2_ix(&fixture, params, remaining);
    let result = send(&mut fixture.svm, &fixture.session, vec![ix]);
    assert!(result.is_err(), "unpinned vault token account must be rejected");
    assert_eq!(token_balance(&fixture.svm, side_usdc), 50_000_000);
}

#[test]
fn execute_v2_cpi_rejects_delegate_on_pinned_account() {
    use gripmint_vault::instructions::StrategyAsset;

    let mut fixture = setup_v2_fixture(300, 5000);
    let delegate = Pubkey::new_unique();
    put_account(&mut fixture.svm, delegate, system_program::ID, Vec::new());
    let (ix_data, remaining) = approve_cpi(&fixture, delegate, 1);

    let params = strategy_params(1, [8u8; 32], true, ix_data, StrategyAsset::Usdc);
    let ix = execute_v2_ix(&fixture, params, remaining);
    let result = send(&mut fixture.svm, &fixture.session, vec![ix]);
    assert!(result.is_err(), "CPI must not leave a delegate on a pinned account");
    assert!(token_delegate(&fixture.svm, fixture.vault_usdc).is_none());
}

#[test]
fn execute_v2_cpi_rejects_owner_change_on_pinned_account() {
    use gripmint_vault::instructions::StrategyAsset;

    let mut fixture = setup_v2_fixture(300, 5000);
    let attacker = Pubkey::new_unique();
    let (ix_data, remaining) = set_owner_cpi(&fixture, attacker);

    let params = strategy_params(1, [9u8; 32], true, ix_data, StrategyAsset::Usdc);
    let ix = execute_v2_ix(&fixture, params, remaining);
    let result = send(&mut fixture.svm, &fixture.session, vec![ix]);
    assert!(result.is_err(), "CPI must not change a pinned account owner");
    assert_eq!(token_owner(&fixture.svm, fixture.vault_usdc), fixture.vault_auth);
}

#[test]
fn execute_v2_attest_then_transfer_consumes_pending_hash() {
    use gripmint_vault::instructions::StrategyAsset;

    let mut fixture = setup_v2_fixture(300, 5000);
    let amount: u64 = 10_000_000;
    let hash = [5u8; 32];
    let params = strategy_params(amount, hash, false, vec![], StrategyAsset::Usdc);
    let ix = execute_v2_ix(&fixture, params, Vec::new());
    assert!(send(&mut fixture.svm, &fixture.session, vec![ix]).is_ok());

    let assets = read_assets(&fixture);
    assert_eq!(assets.last_decision_hash, hash);
    assert!(assets.last_decision_pending);
    assert_eq!(token_balance(&fixture.svm, fixture.vault_usdc), 1_000_000_000);

    let transfer_ix = Instruction::new_with_bytes(
        fixture.program_id,
        &gripmint_vault::instruction::ExecuteTransfer {
            target_program: TOKEN_PROGRAM_ID,
            amount,
            decision_hash: hash,
        }
        .data(),
        gripmint_vault::accounts::ExecuteTransfer {
            session: fixture.session.pubkey(),
            vault: fixture.vault,
            vault_authority: fixture.vault_auth,
            vault_assets: fixture.vault_assets,
            mint: fixture.usdc_mint,
            vault_token_account: fixture.vault_usdc,
            destination_token_account: fixture.destination_usdc,
            token_program: TOKEN_PROGRAM_ID,
        }
        .to_account_metas(None),
    );
    assert!(send(&mut fixture.svm, &fixture.session, vec![transfer_ix.clone()]).is_ok());
    assert_eq!(token_balance(&fixture.svm, fixture.vault_usdc), 1_000_000_000 - amount);
    let assets = read_assets(&fixture);
    assert_eq!(assets.last_decision_hash, [0u8; 32]);
    assert!(!assets.last_decision_pending);
    assert!(send(&mut fixture.svm, &fixture.session, vec![transfer_ix]).is_err());
}

#[test]
fn migrate_assets_adds_pending_flag() {
    let mut fixture = setup_v2_fixture(300, 5000);
    let mut account = fixture.svm.get_account(&fixture.vault_assets).unwrap();
    let new_len = account.data.len();
    account.data.truncate(new_len - 1);
    fixture.svm.set_account(fixture.vault_assets, account).unwrap();

    let migrate_ix = || {
        Instruction::new_with_bytes(
            fixture.program_id,
            &gripmint_vault::instruction::MigrateAssets {}.data(),
            gripmint_vault::accounts::MigrateAssets {
                owner: fixture.owner.pubkey(),
                vault: fixture.vault,
                vault_assets: fixture.vault_assets,
                system_program: system_program::ID,
            }
            .to_account_metas(None),
        )
    };
    let first = send(&mut fixture.svm, &fixture.owner, vec![migrate_ix()]);
    assert!(first.is_ok(), "migrate failed: {first:?}");
    let migrated = read_assets(&fixture);
    assert!(!migrated.last_decision_pending);
    assert_eq!(
        fixture.svm.get_account(&fixture.vault_assets).unwrap().data.len(),
        new_len
    );
}
