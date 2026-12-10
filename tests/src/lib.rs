//! LiteSVM tests for the syn_vault program (LiteSVM is the successor of bankrun).
//!
//! Run with `anchor build && cargo test -p tests` (or `anchor test`).
//!
//! litesvm uses its own generation of Solana crates, so pubkeys and
//! instructions are converted from Anchor types byte-for-byte.

#[cfg(test)]
mod syn_vault_tests;
