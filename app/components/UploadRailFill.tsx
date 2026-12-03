"use client";

import { createContext, useCallback, useContext, useEffect, useState, useSyncExternalStore, type CSSProperties } from "react";
import {
  fillTransform,
  levelSettled,
  shownPercent,
  stepLevel,
  waveLine,
  waveMaskUrl,
  wavePath,
  type LevelState,
} from "@/lib/upload-rail";

/** Height the waves take above the fill line; the level hides them fully at 0 and 100. */
const WAVE_ROOM = 20;

type WaveSpec = { wl: number; wh: number; dur: string; delay: string; mask: string };

function waveSpec(wl: number, wh: number, amplitude: number, crest: number, dur: string, delay: string, rim = 0): WaveSpec {
  const mask = rim
    ? waveMaskUrl(wl, wh, waveLine(wl, amplitude, crest + rim / 2), rim)
    : waveMaskUrl(wl, wh, wavePath(wl, wh, amplitude, crest));
  return { wl, wh, dur, delay, mask };
}

/*
 * Two swells at different lengths and speeds, drifting in opposite directions, so the crest never
 * repeats in an obvious way. Low amplitude keeps it calm. The rim rides the front swell.
 */
const BACK = waveSpec(112, WAVE_ROOM, 3, 2, "7.5s", "-2.4s");
const FRONT = waveSpec(80, WAVE_ROOM, 2.5, 6.5, "4.8s", "-1.1s");
const RIM = waveSpec(80, WAVE_ROOM, 2.5, 6.5, "4.8s", "-1.1s", 1.5);

function waveStyle(spec: WaveSpec): CSSProperties {
  return {
    "--upl-wl": `${spec.wl}px`,
    "--upl-wh": `${spec.wh}px`,
    "--upl-dur": spec.dur,
    "--upl-delay": spec.delay,
    "--upl-mask": spec.mask,
  } as CSSProperties;
}

/**
 * Drives the fill level and the percent text with requestAnimationFrame, outside React, so a progress
 * tick never re-renders the page and small files ease up instead of jumping.
 */
export class LevelAnimator {
  private state: LevelState = { value: 0, velocity: 0 };
  private target = 0;
  private frame = 0;
  private last = 0;
  private reduce = false;
  private readonly fills = new Set<HTMLElement>();
  private readonly texts = new Set<HTMLElement>();

  setReduce(reduce: boolean) {
    this.reduce = reduce;
    if (reduce) this.jump();
  }

  setTarget(target: number) {
    this.target = Math.max(0, Math.min(100, target));
    if (this.reduce) {
      this.jump();
      return;
    }
    if (!this.frame && typeof window !== "undefined") {
      this.last = 0;
      this.frame = window.requestAnimationFrame(this.tick);
    }
  }

  /** Callback ref for the element that moves with the level. */
  readonly attachFill = (node: HTMLElement | null) => {
    if (!node) return;
    this.fills.add(node);
    this.paintFill(node);
    return () => {
      this.fills.delete(node);
    };
  };

  /** Callback ref for text that shows the eased percent. */
  readonly attachText = (node: HTMLElement | null) => {
    if (!node) return;
    this.texts.add(node);
    this.paintText(node);
    return () => {
      this.texts.delete(node);
    };
  };

  stop() {
    if (this.frame) window.cancelAnimationFrame(this.frame);
    this.frame = 0;
  }

  /** Back to empty with no animation, for the next time the rail appears. */
  reset() {
    this.target = 0;
    this.jump();
  }

  private jump() {
    this.stop();
    this.state = { value: this.target, velocity: 0 };
    this.paint();
  }

  private readonly tick = (now: number) => {
    const dt = this.last ? (now - this.last) / 1000 : 1 / 60;
    this.last = now;
    this.state = stepLevel(this.state, this.target, dt);
    if (levelSettled(this.state, this.target)) {
      this.state = { value: this.target, velocity: 0 };
      this.frame = 0;
      this.paint();
      return;
    }
    this.paint();
    this.frame = window.requestAnimationFrame(this.tick);
  };

  private paint() {
    this.fills.forEach((node) => this.paintFill(node));
    this.texts.forEach((node) => this.paintText(node));
  }

  private paintFill(node: HTMLElement) {
    node.style.transform = fillTransform(this.state.value, WAVE_ROOM);
  }

  private paintText(node: HTMLElement) {
    const text = String(shownPercent(this.state.value, this.target));
    if (node.textContent !== text) node.textContent = text;
  }
}

export const LevelContext = createContext<LevelAnimator | null>(null);

export function useLevelAnimator(): LevelAnimator | null {
  return useContext(LevelContext);
}

/** A callback ref that shows the rail's eased percent as text (nothing outside a rail). */
export function useEasedPercentRef(): (node: HTMLElement | null) => (() => void) | undefined {
  const animator = useContext(LevelContext);
  return useCallback((node: HTMLElement | null) => animator?.attachText(node), [animator]);
}

function subscribeReducedMotion(onChange: () => void) {
  const query = window.matchMedia("(prefers-reduced-motion: reduce)");
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
}

export function useReducedMotion(): boolean {
  return useSyncExternalStore(
    subscribeReducedMotion,
    () => window.matchMedia("(prefers-reduced-motion: reduce)").matches,
    () => false,
  );
}

/** One animator per rail; follows `percent` and reduced motion, and starts from empty each time it shows. */
export function useRailLevel(percent: number, visible: boolean): LevelAnimator {
  const [animator] = useState(() => new LevelAnimator());
  const reduce = useReducedMotion();
  useEffect(() => {
    animator.setReduce(reduce);
  }, [animator, reduce]);
  useEffect(() => {
    if (!visible) animator.reset();
  }, [animator, visible]);
  useEffect(() => {
    if (visible) animator.setTarget(percent);
  }, [animator, percent, visible]);
  useEffect(() => () => animator.stop(), [animator]);
  return animator;
}

/**
 * Grey track, orange fill from the bottom, waves on the fill line. Purely decorative: the strip
 * button and the open list carry the real percent for assistive tech.
 */
export function RailFill({ animator, tone, active }: { animator: LevelAnimator; tone: "normal" | "failed"; active: boolean }) {
  const levelRef = useCallback((node: HTMLElement | null) => animator.attachFill(node), [animator]);
  return (
    <div className="upl-fill" data-tone={tone} data-active={active ? "true" : "false"} aria-hidden>
      <div className="upl-level" ref={levelRef}>
        <div className="upl-wave upl-wave-back" style={waveStyle(BACK)} />
        <div className="upl-wave upl-wave-front" style={waveStyle(FRONT)} />
        <div className="upl-wave upl-wave-rim" style={waveStyle(RIM)} />
        <div className="upl-body" />
      </div>
    </div>
  );
}
