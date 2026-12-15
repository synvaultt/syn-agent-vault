import { createContext, useCallback, useContext, useState, type ReactNode } from "react";
import { AnimatePresence, motion } from "motion/react";
import { EASE, SPRING } from "../motion.tsx";

export interface Toast {
  id: number;
  tone: "alert" | "ok" | "volt" | "plain";
  title?: string;
  text: string;
  action?: { label: string; run: () => void };
}

const Ctx = createContext<(t: Omit<Toast, "id">) => void>(() => {});
export const useToast = () => useContext(Ctx);

let seq = 0;

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const dismiss = useCallback((id: number) => setToasts((ts) => ts.filter((t) => t.id !== id)), []);
  const push = useCallback(
    (t: Omit<Toast, "id">) => {
      const id = ++seq;
      setToasts((ts) => [...ts.slice(-3), { ...t, id }]);
      setTimeout(() => dismiss(id), t.tone === "alert" ? 7000 : 5000);
    },
    [dismiss],
  );
  const ring: Record<Toast["tone"], string> = {
    alert: "border-[color-mix(in_srgb,var(--alert)_55%,transparent)]",
    ok: "border-[color-mix(in_srgb,var(--ok)_45%,transparent)]",
    volt: "border-[color-mix(in_srgb,var(--volt)_50%,transparent)]",
    plain: "border-[var(--line)]",
  };
  const head: Record<Toast["tone"], string> = {
    alert: "text-[var(--alert-text)]",
    ok: "text-[var(--ok-text)]",
    volt: "text-[var(--volt-text)]",
    plain: "text-[var(--ink)]",
  };
  return (
    <Ctx.Provider value={push}>
      {children}
      <div
        className="fixed z-50 right-3 left-3 sm:left-auto sm:right-5 bottom-[calc(88px+env(safe-area-inset-bottom))] lg:bottom-5 flex flex-col gap-2 items-stretch sm:items-end pointer-events-none"
        role="status"
        aria-live="polite"
      >
        <AnimatePresence initial={false} mode="popLayout">
        {toasts.map((t) => (
          <motion.div
            key={t.id}
            layout="position"
            initial={{ opacity: 0, y: 14, scale: 0.97 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, x: 24, transition: { duration: 0.2, ease: EASE } }}
            transition={SPRING}
            className={`pointer-events-auto sm:max-w-[400px] rounded-2xl border bg-[var(--surface)] shadow-[0_18px_50px_-18px_rgba(0,0,0,.55)] px-4 py-3 text-[14.5px] leading-snug ${ring[t.tone]}`}
          >
            <div className="flex items-start gap-3">
              <p className="flex-1 min-w-0">
                {t.title && <span className={`font-semibold ${head[t.tone]}`}>{t.title} </span>}
                <span className="text-[var(--ink)]">{t.text}</span>
              </p>
              <button className="text-[var(--subtle)] hover:text-[var(--ink)] -mr-1 px-1" onClick={() => dismiss(t.id)} aria-label="Dismiss">
                ×
              </button>
            </div>
            {t.action && (
              <button
                className="mt-1.5 text-[13px] text-[var(--volt-text)] underline underline-offset-2"
                onClick={() => {
                  t.action!.run();
                  dismiss(t.id);
                }}
              >
                {t.action.label}
              </button>
            )}
          </motion.div>
        ))}
        </AnimatePresence>
      </div>
    </Ctx.Provider>
  );
}
