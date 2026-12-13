use {
    anchor_lang::{prelude::Pubkey, solana_program::{instruction::Instruction, system_program}, InstructionData, ToAccountMetas},
    litesvm::LiteSVM,
    solana_keypair::Keypair,
    solana_message::{Message, VersionedMessage},
    solana_signer::Signer,
    solana_transaction::versioned::VersionedTransaction,
};

fn send(svm: &mut LiteSVM, payer: &Keypair, ixs: Vec<Instruction>) -> litesvm::types::TransactionResult {
    let blockhash = svm.latest_blockhash();
    let msg = Message::new_with_blockhash(&ixs, Some(&payer.pubkey()), &blockhash);
    let tx = VersionedTransaction::try_new(VersionedMessage::Legacy(msg), &[payer]).unwrap();
    svm.send_transaction(tx)
}

fn setup_with_rules(daily_loss_bps: u16, max_position_bps: u16) -> (LiteSVM, Pubkey, Keypair, Keypair, Pubkey) {
    let program_id = gripmint_vault::id();
    let owner = Keypair::new();
    let session = Keypair::new();
    let (vault, _) = Pubkey::find_program_address(&[gripmint_vault::constants::VAULT_SEED, owner.pubkey().as_ref()], &program_id);
    let (vault_auth, _) = Pubkey::find_program_address(&[gripmint_vault::constants::VAULT_AUTH_SEED, vault.as_ref()], &program_id);
    let mut svm = LiteSVM::new();
    let bytes = include_bytes!("../../../target/deploy/gripmint_vault.so");
    svm.add_program(program_id, bytes).unwrap();
    svm.airdrop(&owner.pubkey(), 2_000_000_000).unwrap();
    svm.airdrop(&session.pubkey(), 1_000_000_000).unwrap();
    let rules = gripmint_vault::instructions::VaultRules { daily_loss_bps, max_position_bps, cooldown_secs: 0, allowed_programs: vec![system_program::ID] };
    let init_ix = Instruction::new_with_bytes(program_id, &gripmint_vault::instruction::InitializeVault { rules }.data(), gripmint_vault::accounts::InitializeVault { owner: owner.pubkey(), vault, vault_authority: vault_auth, system_program: system_program::ID }.to_account_metas(None));
    assert!(send(&mut svm, &owner, vec![init_ix]).is_ok());
    let del_ix = Instruction::new_with_bytes(program_id, &gripmint_vault::instruction::DelegateSession { session_key: session.pubkey(), expires_at: 0, can_rebalance: true }.data(), gripmint_vault::accounts::DelegateSession { owner: owner.pubkey(), vault }.to_account_metas(None));
    assert!(send(&mut svm, &owner, vec![del_ix]).is_ok());
    (svm, program_id, owner, session, vault)
}

#[test]
fn rejects_unauthorized_program() {
    let (mut svm, program_id, _owner, session, vault) = setup_with_rules(300, 5000);
    let action = gripmint_vault::instructions::StrategyAction { target_program: Pubkey::new_unique(), amount: 100, current_equity: 1000, expected_out_amount: 100 };
    let ix = Instruction::new_with_bytes(program_id, &gripmint_vault::instruction::ExecuteStrategy { action }.data(), gripmint_vault::accounts::ExecuteStrategy { session: session.pubkey(), vault }.to_account_metas(None));
    assert!(send(&mut svm, &session, vec![ix]).is_err());
}

#[test]
fn rejects_position_limit() {
    let (mut svm, program_id, _owner, session, vault) = setup_with_rules(1000, 2000);
    let too_big = gripmint_vault::instructions::StrategyAction { target_program: system_program::ID, amount: 250, current_equity: 1000, expected_out_amount: 0 };
    let ix = Instruction::new_with_bytes(program_id, &gripmint_vault::instruction::ExecuteStrategy { action: too_big }.data(), gripmint_vault::accounts::ExecuteStrategy { session: session.pubkey(), vault }.to_account_metas(None));
    assert!(send(&mut svm, &session, vec![ix]).is_err());
}

#[test]
fn rejects_daily_loss() {
    let (mut svm, program_id, _owner, session, vault) = setup_with_rules(0, 5000);
    let seed = gripmint_vault::instructions::StrategyAction { target_program: system_program::ID, amount: 10, current_equity: 1000, expected_out_amount: 0 };
    let ix = Instruction::new_with_bytes(program_id, &gripmint_vault::instruction::ExecuteStrategy { action: seed }.data(), gripmint_vault::accounts::ExecuteStrategy { session: session.pubkey(), vault }.to_account_metas(None));
    assert!(send(&mut svm, &session, vec![ix]).is_ok());
    let loss = gripmint_vault::instructions::StrategyAction { target_program: system_program::ID, amount: 10, current_equity: 999, expected_out_amount: 0 };
    let ix = Instruction::new_with_bytes(program_id, &gripmint_vault::instruction::ExecuteStrategy { action: loss }.data(), gripmint_vault::accounts::ExecuteStrategy { session: session.pubkey(), vault }.to_account_metas(None));
    let res = send(&mut svm, &session, vec![ix]);
    assert!(res.is_err(), "expected daily loss fail, got {:?}", res);
}

#[test]
fn rejects_expired_session() {
    let (mut svm, program_id, owner, session, vault) = setup_with_rules(1000, 5000);
    let del_ix = Instruction::new_with_bytes(program_id, &gripmint_vault::instruction::DelegateSession { session_key: session.pubkey(), expires_at: 10, can_rebalance: true }.data(), gripmint_vault::accounts::DelegateSession { owner: owner.pubkey(), vault }.to_account_metas(None));
    assert!(send(&mut svm, &owner, vec![del_ix]).is_ok());
    let mut clock = svm.get_sysvar::<anchor_lang::solana_program::clock::Clock>();
    clock.unix_timestamp = 20;
    svm.set_sysvar(&clock);
    let action = gripmint_vault::instructions::StrategyAction { target_program: system_program::ID, amount: 10, current_equity: 1000, expected_out_amount: 0 };
    let ix = Instruction::new_with_bytes(program_id, &gripmint_vault::instruction::ExecuteStrategy { action }.data(), gripmint_vault::accounts::ExecuteStrategy { session: session.pubkey(), vault }.to_account_metas(None));
    assert!(send(&mut svm, &session, vec![ix]).is_err());
}

#[test]
fn rejects_cooldown() {
    let (mut svm, program_id, owner, session, vault) = {
        let program_id = gripmint_vault::id();
        let owner = Keypair::new();
        let session = Keypair::new();
        let (vault, _) = Pubkey::find_program_address(&[gripmint_vault::constants::VAULT_SEED, owner.pubkey().as_ref()], &program_id);
        let (vault_auth, _) = Pubkey::find_program_address(&[gripmint_vault::constants::VAULT_AUTH_SEED, vault.as_ref()], &program_id);
        let mut svm = LiteSVM::new();
        let bytes = include_bytes!("../../../target/deploy/gripmint_vault.so");
        svm.add_program(program_id, bytes).unwrap();
        svm.airdrop(&owner.pubkey(), 2_000_000_000).unwrap();
        svm.airdrop(&session.pubkey(), 1_000_000_000).unwrap();
        let rules = gripmint_vault::instructions::VaultRules { daily_loss_bps: 1000, max_position_bps: 5000, cooldown_secs: 60, allowed_programs: vec![system_program::ID] };
        let init_ix = Instruction::new_with_bytes(program_id, &gripmint_vault::instruction::InitializeVault { rules }.data(), gripmint_vault::accounts::InitializeVault { owner: owner.pubkey(), vault, vault_authority: vault_auth, system_program: system_program::ID }.to_account_metas(None));
        assert!(send(&mut svm, &owner, vec![init_ix]).is_ok());
        let del_ix = Instruction::new_with_bytes(program_id, &gripmint_vault::instruction::DelegateSession { session_key: session.pubkey(), expires_at: 0, can_rebalance: true }.data(), gripmint_vault::accounts::DelegateSession { owner: owner.pubkey(), vault }.to_account_metas(None));
        assert!(send(&mut svm, &owner, vec![del_ix]).is_ok());
        (svm, program_id, owner, session, vault)
    };
    let action = gripmint_vault::instructions::StrategyAction { target_program: system_program::ID, amount: 10, current_equity: 1000, expected_out_amount: 0 };
    let ix = Instruction::new_with_bytes(program_id, &gripmint_vault::instruction::ExecuteStrategy { action: action.clone() }.data(), gripmint_vault::accounts::ExecuteStrategy { session: session.pubkey(), vault }.to_account_metas(None));
    assert!(send(&mut svm, &session, vec![ix]).is_ok());
    let ix2 = Instruction::new_with_bytes(program_id, &gripmint_vault::instruction::ExecuteStrategy { action }.data(), gripmint_vault::accounts::ExecuteStrategy { session: session.pubkey(), vault }.to_account_metas(None));
    assert!(send(&mut svm, &session, vec![ix2]).is_err());
}
