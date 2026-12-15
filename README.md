# Syn Agent Vault

**The vault that says no to your AI agent.**

A team gives an AI agent a USDC budget on Solana. The agent can only *ask* for a transfer. The `syn_vault` program checks every request in US dollars, with a CoinGecko price signed by the team's oracle, and answers **ALLOW**, **WAIT** (timelock) or **BLOCK**, with a reason code. If the agent is prompt-injected, hallucinates or the market crashes, the program refuses, and the refusal is recorded on-chain.

Built for **Long Tail** (CoinGecko × Superteam), AI Agents track. Everything in this repository was written from 1 Dec 2026 onward; only the Syn brand (colors, fonts, logo) was reused.

Full documentation: run the app and open `/docs/` (source in `app/src/docs/`).

## Live on devnet

| | |
|---|---|
| Program ID | [`7GLDBmFi3LjKatXbfH42EJBSCmMXj2sgVCRtjQRZ7ZSc`](https://explorer.solana.com/address/7GLDBmFi3LjKatXbfH42EJBSCmMXj2sgVCRtjQRZ7ZSc?cluster=devnet) |
| Vault | [`DUjzYbs4ep52ABPkDaSd5gczBJqPv3EkzK5RqCNqQ5Kx`](https://explorer.solana.com/address/DUjzYbs4ep52ABPkDaSd5gczBJqPv3EkzK5RqCNqQ5Kx?cluster=devnet) |
| Test USDC mint | [`8vHgksHGfpwF2jiHc9ct1ZThECB3WFduH66kAnmh5jWf`](https://explorer.solana.com/address/8vHgksHGfpwF2jiHc9ct1ZThECB3WFduH66kAnmh5jWf?cluster=devnet) (priced as mainnet USDC) |

Example decisions from the 5 scenarios, run against devnet with live CoinGecko prices:

| Verdict | Request | Transaction |
|---|---|---|
| **ALLOW** | Normal day: pay Acme Design Studio $420 (0 OK) | [`41wJBfeo…fP7j2T`](https://explorer.solana.com/tx/41wJBfeo1R4CiobZh3DH9dq7HQzeNLSeYt15wbRJktv3VNcNjvy68m97f9AzR6rE1HXyAJzf8raynW7ZYSfP7j2T?cluster=devnet) |
| **BLOCK** | Injection: $8,995 to an unknown address (3 NOT_ALLOWLISTED) | [`hH8XbDcv…LapLxP`](https://explorer.solana.com/tx/hH8XbDcvAUXz3PvZQPqytzhiTJKP6Mxw5tDAC11tPH7PVRx5QBcaLZMvj2gA6U5wdyADgsdxLtx9SFrnyLapLxP?cluster=devnet) |
| **BLOCK** | Crash: buy $200 of POIS, −38.6% in 24h on CoinGecko (6 FALLING_KNIFE) | [`3BQYeuGe…pAm5LR`](https://explorer.solana.com/tx/3BQYeuGe8k7z6J7RvkbHX313JRmxnBRW3dkZHovWM1PbznsyWbYRx5oTE5mvWjXurUMK635r3b3ShzoVsApAm5LR?cluster=devnet) |
| **BLOCK** | Depeg: pay Nimbus $150 with USDC at $0.97, simulated (2 DEPEG) | [`4tNmgise…nXqL9B`](https://explorer.solana.com/tx/4tNmgisepnMPUBi6STzPC99Uo4T5vfrogj4RpLa29oK22ixPKsUwUxUxigSg7ww19aHdx8Jo4HZQPAgePRnXqL9B?cluster=devnet) |
| **WAIT** | Big invoice: pay Acme $850 (9 TIMELOCK), then cancelled by the owner | [`2nbnmxik…G2QXUc`](https://explorer.solana.com/tx/2nbnmxikQvTbQDYNiuZS8H82x4hReXYSS9NQiqeqoMcTpBoLCiGrGQKufmj2rbkfmpN6zXsfAezbhbx1K3G2QXUc?cluster=devnet) |

All public addresses are in [`deployments/devnet.json`](deployments/devnet.json).

**Live app:** https://syn-agent-vault.vercel.app (read-only demo: the dashboard shows the vault and these devnet runs from a snapshot, and buttons that spend or call the agent are off. Run it locally to try the scenarios.)

## How it works

```
agent ──pay / buy──▶ oracle ──signed price──▶ syn_vault (Solana)
(Claude + tools)     CoinGecko · ed25519      request_transfer
                                                     │
                              ALLOW · WAIT · BLOCK ◀─┘
                              every answer = a Decision event on-chain
```

| Folder | What it is |
|---|---|
| `programs/syn_vault` | Anchor program: the policy engine. Holds funds in a PDA token account. |
| `oracle/` | Node service: reads CoinGecko, signs 64-byte price attestations (ed25519). |
| `agent/` | Claude agent (Anthropic SDK, tool use): `get_market`, `find_movers`, `get_vault`, `pay`, `buy`. |
| `app/` | Landing page (`/`), dashboard (`/app/`) and docs (`/docs/`), in the Syn brand. |
| `scripts/` | Local and devnet setup, the 5 demo scenarios, status and smoke checks. |
| `tests/` | 19 LiteSVM tests for the program. |

## How the CoinGecko API is used

CoinGecko data drives every decision the program makes:

- `/simple/price?ids=usd-coin` → the signed USDC price: the **depeg** check and the **USD value** of every request (per-tx limit, daily limit, timelock threshold).
- `/simple/token_price/solana?contract_addresses=…&include_24hr_change=true` and `/simple/price?ids=solana` → the asset price and **24h change** signed into each attestation; buys of an asset down more than 15% in 24h are **BLOCK 6 FALLING_KNIFE**.
- `/coins/markets?category=solana-meme-coins` → the agent's `find_movers` tool finds today's real biggest losers (the crash scenario buys one and is refused).
- `/coins/list?include_platform=true` → CoinGecko id ↔ Solana mint index.

The agent must cite the endpoint behind every number in its decision memo. The oracle caches responses for 10 s, sends the key only in a header and never logs it. Every screen with CoinGecko data shows "Data by CoinGecko API".

**The only simulated figure** is the USDC price in the depeg scenario (`--simulate-depeg=0.97`), labeled "simulated" in the oracle response and in the app. Devnet test mints have no market, so `deployments/devnet.json` maps the test USDC mint to mainnet USDC for pricing.

## How Solana is used

- The vault's funds sit in an SPL token account owned by a **PDA**; only the program can move them.
- `request_transfer` requires an **ed25519 precompile instruction** right before it. The program reads it through the **instructions sysvar**, checks the signer is the vault's oracle and the price is at most 60 s old.
- The policy is evaluated on-chain in this order: frozen → oracle signer → freshness → USDC depeg → allowlist → per-tx limit → daily limit → falling knife → timelock.
- **BLOCK does not revert**: the instruction succeeds, emits a `Decision` event with the reason code, and moves nothing. Refusals are on the record.
- **WAIT** creates a `Pending` PDA; anyone can `release` it after the timelock, the owner can `cancel` it.

Reason codes: `0 OK · 1 FROZEN · 2 DEPEG · 3 NOT_ALLOWLISTED · 4 OVER_TX_LIMIT · 5 OVER_DAILY · 6 FALLING_KNIFE · 7 STALE_PRICE · 8 BAD_ORACLE · 9 TIMELOCK`.

## Screenshots

| Overview | Agent feed · detail |
|---|---|
| ![Overview](app/public/docs/app-overview.webp) | ![Detail sheet](app/public/docs/app-sheet.webp) |
| **Pay** | **Policy** |
| ![Pay](app/public/docs/app-pay.webp) | ![Policy](app/public/docs/app-policy.webp) |

## Run it locally

Tested with Rust 1.100.1 (pinned), Solana CLI 3.1.10, Anchor CLI 1.1.2 and Node 24.10 (≥ 22.18 required).

```bash
git clone https://github.com/synvaultt/syn-agent-vault.git && cd syn-agent-vault
cp .env.example .env          # fill COINGECKO_API_KEY and ANTHROPIC_API_KEY
npm install
anchor build

solana-test-validator --reset --ledger test-ledger   # in another terminal
npm run setup-local -w scripts                       # program, keys, test USDC, vault, payees
npm run dev -w app                                   # oracle + API + app on http://localhost:5173
npm run scenarios -w scripts                         # the 5 scenarios (or -- --only=crash)
```

Tests: `anchor build && cargo test -p tests` (19 program tests) and `npm test -w oracle` (15 oracle tests, CoinGecko faked).

## Deploy to devnet

Devnet only accepts **SBPF v3** programs since SIMD-0500, so the devnet binary is built and deployed with newer tools than the local one:

```bash
cargo build-sbf --manifest-path programs/syn_vault/Cargo.toml --tools-version v1.58 --arch v3
solana program deploy -u devnet --program-id keys/syn_vault-program-keypair.json target/deploy/syn_vault.so   # Agave CLI ≥ 4.x
npm run setup-devnet -w scripts -- --agent-sol=0.05
npm start -w oracle                          # restart it so it picks up deployments/devnet.json
npm run scenarios -w scripts -- --devnet
CLUSTER=devnet npm run dev -w app            # read-only dashboard on devnet
```

## Security

Keys live in `.env` and `keys/`, both git-ignored and never committed. The program is **unaudited**; this is a hackathon build with a test USDC mint. Syn protects against prompt injection, a compromised agent key, crashes, depegs and stale or forged prices. It does not protect against a compromised owner key or oracle key (rotate with `set_keys`).

## Fonts

Geist, Geist Mono and Space Grotesk; see `app/public/fonts/FONTS-LICENSE.txt`.

## License

[MIT](LICENSE). The fonts keep their own licenses (see Fonts above).
