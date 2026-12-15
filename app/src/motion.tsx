import { useEffect, useRef, useState, type ReactNode } from "react";
import { MotionConfig, animate, motion, useInView, useReducedMotion, type Transition, type Variants } from "motion/react";

/**
 * One motion language for the landing and the app.
 * - one curve everywhere; 200–400 ms for UI, up to 700 ms for section entrances
 * - only transform and opacity are animated
 * - prefers-reduced-motion → final state, no movement
 */
export const EASE = [0.2, 0.8, 0.2, 1] as const;
export const UI: Transition = { duration: 0.3, ease: EASE };
export const FAST: Transition = { duration: 0.2, ease: EASE };
export const ENTER: Transition = { duration: 0.7, ease: EASE };
export const SPRING: Transition = { type: "spring", stiffness: 380, damping: 34, mass: 0.9 };
export const STAGGER = 0.07;

export function MotionRoot({ children }: { children: ReactNode }) {
  return (
    <MotionConfig reducedMotion="user" transition={UI}>
      {children}
    </MotionConfig>
  );
}

/** True when the OS asks for less motion. */
export const useCalm = () => useReducedMotion() ?? false;

type Tag = "div" | "section" | "header" | "li" | "ul";

/** Section entrance: fade + 16 px up, once, when scrolled into view. */
export function Reveal({ children, className, delay = 0, as = "div", id }: { children: ReactNode; className?: string; delay?: number; as?: Tag; id?: string }) {
  const calm = useCalm();
  const C = motion[as] as typeof motion.div;
  return (
    <C
      id={id}
      className={className}
      initial={calm ? false : { opacity: 0, y: 16 }}
      whileInView={{ opacity: 1, y: 0 }}
      viewport={{ once: true, amount: 0.15 }}
      transition={{ ...ENTER, delay: delay / 1000 }}
    >
      {children}
    </C>
  );
}

const listV: Variants = { hidden: {}, show: { transition: { staggerChildren: STAGGER } } };
const itemV: Variants = { hidden: { opacity: 0, y: 16 }, show: { opacity: 1, y: 0, transition: { duration: 0.5, ease: EASE } } };

/**
 * A list or grid whose children (`<Item>`) enter one after another.
 * `onMount` plays on mount (app views); otherwise on scroll into view (landing).
 */
export function Stagger({ children, className, as = "div", onMount, delay = 0 }: { children: ReactNode; className?: string; as?: Tag; onMount?: boolean; delay?: number }) {
  const calm = useCalm();
  const C = motion[as] as typeof motion.div;
  const v: Variants = delay ? { hidden: {}, show: { transition: { staggerChildren: STAGGER, delayChildren: delay / 1000 } } } : listV;
  return (
    <C
      className={className}
      variants={v}
      initial={calm ? false : "hidden"}
      {...(onMount ? { animate: "show" } : { whileInView: "show", viewport: { once: true, amount: 0.1 } })}
    >
      {children}
    </C>
  );
}

export function Item({ children, className, as = "div" }: { children: ReactNode; className?: string; as?: Tag }) {
  const C = motion[as] as typeof motion.div;
  return (
    <C className={className} variants={itemV}>
      {children}
    </C>
  );
}

/**
 * A number that counts from 0 the first time it is seen, then glides between later values.
 * Formatting is the caller's (e.g. USD with no cents).
 */
export function CountUp({ value, format = (n) => String(Math.round(n)), ms = 1100, className }: { value: number; format?: (n: number) => string; ms?: number; className?: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  const seen = useInView(ref, { once: true, amount: 0.4 });
  const calm = useCalm();
  const shown = useRef(0);
  const [n, setN] = useState(calm ? value : 0);
  useEffect(() => {
    if (calm) {
      shown.current = value;
      setN(value);
      return;
    }
    if (!seen) return;
    const ctl = animate(shown.current, value, {
      duration: ms / 1000,
      ease: EASE,
      onUpdate: (v) => {
        shown.current = v;
        setN(v);
      },
    });
    return () => ctl.stop();
  }, [seen, value, calm, ms]);
  return (
    <span ref={ref} className={`tabular-nums ${className ?? ""}`}>
      {format(n)}
    </span>
  );
}
