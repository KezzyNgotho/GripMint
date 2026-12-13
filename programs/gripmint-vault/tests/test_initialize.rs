use {
    anchor_lang::{
        prelude::Pubkey,
        solana_program::{instruction::Instruction, system_program},
        AccountDeserialize, InstructionData, ToAccountMetas,
    },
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

#[test]
fn test_initialize_and_guardrails() {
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

    let rules = gripmint_vault::instructions::VaultRules {
        daily_loss_bps: 300,      // 3%
        max_position_bps: 5000,   // 50%
        cooldown_secs: 60,
        allowed_programs: vec![system_program::ID],
    };

    let init_ix = Instruction::new_with_bytes(
        program_id,
        &gripmint_vault::instruction::InitializeVault { rules: rules.clone() }.data(),
        gripmint_vault::accounts::InitializeVault {
            owner: owner.pubkey(),
            vault,
            vault_authority: vault_auth,
            system_program: system_program::ID,
        }
        .to_account_metas(None),
    );
    let res = send(&mut svm, &owner, vec![init_ix]);
    assert!(res.is_ok(), "init failed: {:?}", res.err());

    let acct = svm.get_account(&vault).unwrap();
    let mut data: &[u8] = &acct.data;
    let v = gripmint_vault::state::Vault::try_deserialize(&mut data).unwrap();
    assert_eq!(v.owner, owner.pubkey());
    assert_eq!(v.daily_loss_bps, 300);
    assert!(!v.session_active);

    // delegate session
    let del_ix = Instruction::new_with_bytes(
        program_id,
        &gripmint_vault::instruction::DelegateSession { session_key: session.pubkey(), expires_at: 0, can_rebalance: true }.data(),
        gripmint_vault::accounts::DelegateSession { owner: owner.pubkey(), vault }.to_account_metas(None),
    );
    assert!(send(&mut svm, &owner, vec![del_ix]).is_ok());

    // unauthorized program should fail
    let bad_action = gripmint_vault::instructions::StrategyAction {
        target_program: Pubkey::new_unique(),
        amount: 100,
        current_equity: 1000,
        expected_out_amount: 100,
    };
    let bad_ix = Instruction::new_with_bytes(
        program_id,
        &gripmint_vault::instruction::ExecuteStrategy { action: bad_action }.data(),
        gripmint_vault::accounts::ExecuteStrategy { session: session.pubkey(), vault }.to_account_metas(None),
    );
    let bad = send(&mut svm, &session, vec![bad_ix]);
    assert!(bad.is_err(), "non-whitelisted program must fail");

    // allowed program should pass
    let ok_action = gripmint_vault::instructions::StrategyAction {
        target_program: system_program::ID,
        amount: 100,
        current_equity: 1000,
        expected_out_amount: 100,
    };
    let ok_ix = Instruction::new_with_bytes(
        program_id,
        &gripmint_vault::instruction::ExecuteStrategy { action: ok_action }.data(),
        gripmint_vault::accounts::ExecuteStrategy { session: session.pubkey(), vault }.to_account_metas(None),
    );
    let ok = send(&mut svm, &session, vec![ok_ix]);
    assert!(ok.is_ok(), "whitelisted action should pass: {:?}", ok.err());
}
