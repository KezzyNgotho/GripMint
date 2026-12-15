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

/// Must match the feature flavor under test (see test_guardrails.rs).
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

fn setup() -> (LiteSVM, Pubkey, Keypair, Keypair, Pubkey) {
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
        daily_loss_bps: 300,
        max_position_bps: 5000,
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

fn set_paused_ix(program_id: Pubkey, owner: &Keypair, vault: Pubkey, paused: bool) -> Instruction {
    Instruction::new_with_bytes(
        program_id,
        &gripmint_vault::instruction::SetPaused { paused }.data(),
        gripmint_vault::accounts::SetPaused {
            owner: owner.pubkey(),
            vault,
        }
        .to_account_metas(None),
    )
}

fn read_paused(svm: &LiteSVM, vault: Pubkey) -> bool {
    let acct = svm.get_account(&vault).unwrap();
    let mut data: &[u8] = &acct.data;
    gripmint_vault::state::Vault::try_deserialize(&mut data)
        .unwrap()
        .paused
}

/// Runs in both flavors: proves the pause flag round-trips without touching
/// the (production-disabled) execute path.
#[test]
fn set_paused_roundtrip() {
    let (mut svm, program_id, owner, _session, vault) = setup();

    assert!(!read_paused(&svm, vault));
    assert!(send(&mut svm, &owner, vec![set_paused_ix(program_id, &owner, vault, true)]).is_ok());
    assert!(read_paused(&svm, vault), "paused must persist on-chain");

    assert!(send(&mut svm, &owner, vec![set_paused_ix(program_id, &owner, vault, false)]).is_ok());
    assert!(!read_paused(&svm, vault), "resume must persist on-chain");
}

/// Full pause semantics via the legacy execute path — legacy-enabled builds only.
#[cfg(feature = "legacy-execute")]
#[test]
fn pause_blocks_then_resume_allows() {
    let (mut svm, program_id, owner, session, vault) = setup();

    assert!(send(&mut svm, &owner, vec![set_paused_ix(program_id, &owner, vault, true)]).is_ok());
    assert!(read_paused(&svm, vault));

    let action = gripmint_vault::instructions::StrategyAction {
        target_program: system_program::ID,
        amount: 10,
        current_equity: 1000,
        expected_out_amount: 0,
    };
    let blocked_ix = Instruction::new_with_bytes(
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
    assert!(
        send(&mut svm, &session, vec![blocked_ix]).is_err(),
        "paused vault must block strategy"
    );

    assert!(send(&mut svm, &owner, vec![set_paused_ix(program_id, &owner, vault, false)]).is_ok());

    let allowed_action = gripmint_vault::instructions::StrategyAction {
        target_program: system_program::ID,
        amount: 11,
        current_equity: 1000,
        expected_out_amount: 0,
    };
    let allowed_ix = Instruction::new_with_bytes(
        program_id,
        &gripmint_vault::instruction::ExecuteStrategy {
            action: allowed_action,
        }
        .data(),
        gripmint_vault::accounts::ExecuteStrategy {
            session: session.pubkey(),
            vault,
        }
        .to_account_metas(None),
    );
    let res = send(&mut svm, &session, vec![allowed_ix]);
    assert!(
        res.is_ok(),
        "resumed vault should allow strategy: {:?}",
        res.err()
    );
}
