import idl from "../idl.json" with { type: "json" };
import { Address, getAddressEncoder, getProgramDerivedAddress, getUtf8Encoder } from "@solana/kit";

export const GRIPMINT_IDL = idl as any;
export const GRIPMINT_PROGRAM_ID = GRIPMINT_IDL.address as Address;

export async function deriveVault(owner: Address) {
  return getProgramDerivedAddress({ programAddress: GRIPMINT_PROGRAM_ID, seeds: [getUtf8Encoder().encode("vault"), getAddressEncoder().encode(owner)] });
}
export async function deriveVaultAuthority(vault: Address) {
  return getProgramDerivedAddress({ programAddress: GRIPMINT_PROGRAM_ID, seeds: [getUtf8Encoder().encode("vault-auth"), getAddressEncoder().encode(vault)] });
}

export function getInstructionNames() { return (GRIPMINT_IDL.instructions || []).map((i: any) => i.name); }
