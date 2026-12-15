import { useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { EASE, SPRING, STAGGER } from "../motion.tsx";
import type { VaultView } from "../types.ts";
import { post, short } from "../lib.ts";
import { IconClose, IconExternal, IconSpinner } from "../icons.tsx";
import { Avatar } from "../components/bits.tsx";
import { useToast } from "../components/Toasts.tsx";

const BASE58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const MAX = 16;

interface Result {
  title: string;
  explorer: string;
}

type ModalProps = { open: boolean; onClose: () => void; onDone: (r: Result) => void; vault: VaultView };

function AddModal(props: ModalProps) {
  return <AnimatePresence>{props.open && <AddForm key="add" {...props} />}</AnimatePresence>;
}

function AddForm({ open, onClose, onDone, vault }: ModalProps) {
  const [address, setAddress] = useState("");
  const [name, setName] = useState("");
  const [team, setTeam] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const first = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    setAddress("");
    setName("");
    setTeam("");
    setError(null);
    setTimeout(() => first.current?.focus(), 50);
    const k = (e: KeyboardEvent) => e.key === "Escape" && !busy && onClose();
    addEventListener("keydown", k);
    return () => removeEventListener("keydown", k);
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!open) return null;
  const a = address.trim();
  const addrError =
    a && !BASE58.test(a)
      ? "That isn't a Solana address (base58, 32–44 characters)."
      : vault.allowlist.some((x) => x.address === a)
        ? "This address is already on the allowlist."
        : a === vault.agent
          ? "That's the agent's own key. The vault never pays the agent."
          : null;
  const valid = BASE58.test(a) && !addrError && name.trim().length > 0;

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await post<Result>("/api/allowlist", { op: "add", address: a, name: name.trim(), team: team.trim() });
      onDone(r);
      onClose();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 grid place-items-end sm:place-items-center sm:p-6" role="dialog" aria-modal="true" aria-labelledby="add-title">
      <motion.div
        className="absolute inset-0 bg-black/60 backdrop-blur-[8px]"
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
        transition={{ duration: 0.25, ease: EASE }}
        onClick={() => !busy && onClose()}
      />
      <motion.form
        initial={{ opacity: 0, y: 24, scale: 0.97 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        exit={{ opacity: 0, y: 12, scale: 0.98, transition: { duration: 0.2, ease: EASE } }}
        transition={SPRING}
        className="relative w-full sm:max-w-[520px] max-h-[94dvh] overflow-y-auto rounded-t-[26px] sm:rounded-[26px] border border-[var(--line)] bg-[var(--surface)] shadow-[0_40px_100px_-30px_rgba(0,0,0,.7)]"
        onSubmit={(e) => {
          e.preventDefault();
          if (valid && !busy) submit();
        }}
      >
        <header className="flex items-center justify-between gap-3 px-5 sm:px-6 py-4 border-b border-[var(--line)]">
          <h2 id="add-title" className="font-display font-semibold text-[19px] tracking-[-0.02em]">
            Add a person to the allowlist
          </h2>
          <button type="button" className="icon-btn !w-9 !h-9" onClick={onClose} aria-label="Close" disabled={busy}>
            <IconClose size={18} />
          </button>
        </header>
        <div className="p-5 sm:p-6 grid gap-4 pb-[calc(24px+env(safe-area-inset-bottom))]">
          <label className="block">
            <span className="label block mb-2">Wallet address</span>
            <input ref={first} className="field font-mono !text-[14px]" placeholder="Solana address, e.g. 7xKX…AsU" value={address} onChange={(e) => setAddress(e.target.value)} spellCheck={false} autoComplete="off" />
            {addrError && <span className="block text-[12.5px] text-[var(--alert-text)] mt-1.5">{addrError}</span>}
          </label>
          <div className="grid sm:grid-cols-2 gap-4">
            <label className="block">
              <span className="label block mb-2">Name</span>
              <input className="field" placeholder="Maria Souza" value={name} maxLength={40} onChange={(e) => setName(e.target.value)} />
            </label>
            <label className="block">
              <span className="label block mb-2">City · team</span>
              <input className="field" placeholder="Recife · Design" value={team} maxLength={60} onChange={(e) => setTeam(e.target.value)} />
            </label>
          </div>
          <div className="rounded-2xl bg-[var(--surface-2)] px-4 py-3 text-[14px] text-[var(--muted)]">
            Only the owner key can add people. A stolen agent key can't add itself, so it can't send money to itself. This signs{" "}
            <span className="font-mono text-[13px]">set_allowlist</span> with the owner key ({vault.cluster}) and creates the person's USDC account.
          </div>
          {error && <div className="text-[13.5px] text-[var(--alert-text)]">{error}</div>}
          <button type="submit" className="btn btn-volt btn-lg w-full" disabled={!valid || busy || vault.allowlist.length >= MAX}>
            {busy && <IconSpinner />}
            {busy ? "Signing with the owner key…" : vault.allowlist.length >= MAX ? `The allowlist is full (${MAX})` : "Add to allowlist"}
          </button>
        </div>
      </motion.form>
    </div>
  );
}

export function AllowlistView({ vault, onChanged }: { vault: VaultView | null; onChanged: () => void }) {
  const [adding, setAdding] = useState(false);
  const [confirm, setConfirm] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const toast = useToast();

  if (!vault) return <div className="card p-6 text-[14px] text-[var(--subtle)]">Loading the vault…</div>;
  const can = vault.owner_actions;

  const remove = async (address: string, name: string) => {
    setBusy(address);
    try {
      const r = await post<Result>("/api/allowlist", { op: "remove", address });
      onChanged();
      toast({ tone: "plain", title: "Removed.", text: `${name} can no longer receive money from the vault.`, action: { label: "View transaction", run: () => open(r.explorer, "_blank") } });
    } catch (e) {
      toast({ tone: "alert", title: "Not removed.", text: (e as Error).message });
    } finally {
      setBusy(null);
      setConfirm(null);
    }
  };

  return (
    <section className="card p-4 sm:p-6 min-w-0">
      <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="font-display font-semibold text-[21px] tracking-[-0.025em]">Allowlist</h2>
          <p className="text-[14.5px] text-[var(--muted)] mt-1.5 max-w-[760px]">
            Only these addresses can ever receive money from the vault. Changing the list needs the owner key, not the agent key that sends payments. Anything else
            is blocked on-chain with <span className="font-mono text-[13px]">3 NOT_ALLOWLISTED</span>.
          </p>
        </div>
        {can && (
          <button className="btn btn-volt shrink-0 w-full sm:w-auto" onClick={() => setAdding(true)} disabled={vault.allowlist.length >= MAX}>
            <span className="text-[18px] leading-none">+</span> Add person
          </button>
        )}
      </div>

      <div className="mt-4 -mx-2 sm:-mx-3">
        <AnimatePresence initial={true} mode="popLayout">
        {vault.allowlist.map((a, k) => {
          const name = a.name ?? short(a.address, 5);
          return (
            <motion.div
              key={a.address}
              layout="position"
              initial={{ opacity: 0, y: 16 }}
              animate={{ opacity: 1, y: 0, transition: { duration: 0.45, ease: EASE, delay: Math.min(k, 8) * STAGGER } }}
              exit={{ opacity: 0, x: -16, transition: { duration: 0.25, ease: EASE } }}
              transition={SPRING}
              className="flex items-center gap-3 sm:gap-3.5 px-2 sm:px-3 py-3 min-w-0 border-t border-[var(--line)] first:border-t-0"
            >
              <Avatar name={name} />
              <div className="min-w-0 flex-1">
                <div className="text-[15px] font-medium truncate">{name}</div>
                <div className="text-[13px] text-[var(--subtle)] truncate">
                  {a.team ?? "—"}
                  <span className="sm:hidden font-mono"> · {short(a.address, 4)}</span>
                </div>
              </div>
              <span className="hidden sm:inline font-mono text-[13px] text-[var(--subtle)]" title={a.address}>
                {short(a.address, 5)}
              </span>
              <span className="badge badge-paid shrink-0">Allowed</span>
              {can &&
                (confirm === a.address ? (
                  <span className="flex items-center gap-1.5 shrink-0">
                    <button className="btn btn-sm btn-danger" disabled={busy != null} onClick={() => remove(a.address, name)}>
                      {busy === a.address ? <IconSpinner /> : null}
                      Remove
                    </button>
                    <button className="btn btn-sm btn-ghost hidden sm:inline-flex" disabled={busy != null} onClick={() => setConfirm(null)}>
                      Keep
                    </button>
                  </span>
                ) : (
                  <button className="icon-btn !w-8 !h-8 shrink-0 text-[var(--subtle)] hover:text-[var(--alert-text)]" aria-label={`Remove ${name}`} title="Remove" onClick={() => setConfirm(a.address)}>
                    <IconClose size={15} />
                  </button>
                ))}
            </motion.div>
          );
        })}
        </AnimatePresence>
      </div>

      <div className="mt-4 pt-3 border-t border-[var(--line)] flex flex-wrap items-center justify-between gap-2 text-[12.5px] text-[var(--subtle)]">
        <span>
          {vault.allowlist.length} of {MAX} slots · stored in the vault account on Solana
        </span>
        <a className="inline-flex items-center gap-1 hover:text-[var(--ink)]" href={vault.links.vault} target="_blank" rel="noreferrer">
          Vault account <IconExternal size={13} />
        </a>
      </div>

      <AddModal
        open={adding}
        vault={vault}
        onClose={() => setAdding(false)}
        onDone={(r) => {
          onChanged();
          toast({ tone: "ok", title: "Added.", text: `${r.title.replace(/^Owner added /, "").replace(/ to the allowlist$/, "")} can now be paid.`, action: { label: "View transaction", run: () => open(r.explorer, "_blank") } });
        }}
      />
    </section>
  );
}
