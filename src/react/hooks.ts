import { useCallback, useEffect, useRef, useState } from "react";
import { dither, generate, type DithError, type DitherOptions, type DitherResult, type DithWorker, type GenerateOptions, type Generator, type Input, type Preset } from "../index.ts";
import { toDithError } from "../errors.ts";

/** Extra behavior options for `useDither` and `useGenerate`. */
export interface UseDitherConfig {
  /** Set `false` to skip running until ready (default `true`). */
  enabled?: boolean;
  /** Optional Web Worker created with `connectWorker()` to run off the main thread. */
  worker?: DithWorker;
  /** Keep the previous `result` visible while a new render is in flight (default `true`). */
  keepPreviousResult?: boolean;
}

/** Reactive state returned by `useDither` and `useGenerate`. */
export interface UseDitherState {
  /** Latest rendered `DitherResult`, or `null` before the first render completes. */
  result: DitherResult | null;
  /** `true` while a render is currently running. */
  loading: boolean;
  /** Latest `DithError` if the last render failed, else `null`. */
  error: DithError | null;
  /** Imperatively re-run the current render. */
  reload: () => void;
}

/** Stable serialization key for options objects so inline literals do not trigger redundant renders. */
export function stableOptionsKey(options: unknown): string {
  if (options === undefined) return "";
  if (typeof options === "string") return JSON.stringify(options);
  if (typeof options !== "object" || options === null) return String(options);
  try {
    return JSON.stringify(options, (_key, value: unknown) => {
      if (typeof value === "bigint") return `${value}n`;
      if (value && typeof value === "object" && !Array.isArray(value)) {
        const sorted: Record<string, unknown> = {};
        for (const k of Object.keys(value as Record<string, unknown>).sort()) {
          sorted[k] = (value as Record<string, unknown>)[k];
        }
        return sorted;
      }
      return value;
    });
  } catch {
    return String(Date.now());
  }
}

/**
 * Dither an image reactively in React. Accepts any `diths` input (URL, `Blob`/`File`,
 * `ImageData`, `HTMLImageElement`, `HTMLCanvasElement`, `Uint8Array`, etc.) and re-runs
 * whenever `input` or serialized `options` change, cancelling stale in-flight renders.
 */
export function useDither(
  input: Input | null | undefined,
  options?: DitherOptions | Preset,
  config: UseDitherConfig = {},
): UseDitherState {
  const { enabled = true, worker, keepPreviousResult = true } = config;
  const [result, setResult] = useState<DitherResult | null>(null);
  const [loading, setLoading] = useState<boolean>(false);
  const [error, setError] = useState<DithError | null>(null);
  const [tick, setTick] = useState<number>(0);

  const optionsKey = stableOptionsKey(options);
  const optionsRef = useRef<DitherOptions | Preset | undefined>(options);
  optionsRef.current = options;

  const runIdRef = useRef<number>(0);

  const reload = useCallback((): void => {
    setTick((n) => n + 1);
  }, []);

  useEffect(() => {
    if (!enabled || input === null || input === undefined) {
      setLoading(false);
      if (input === null || input === undefined) {
        setResult(null);
        setError(null);
      }
      return;
    }

    const id = ++runIdRef.current;
    setLoading(true);
    setError(null);
    if (!keepPreviousResult) setResult(null);

    const run = worker ? worker.dither(input, optionsRef.current) : dither(input, optionsRef.current);
    run.then(
      (out) => {
        if (runIdRef.current !== id) return;
        setResult(out);
        setError(null);
        setLoading(false);
      },
      (err: unknown) => {
        if (runIdRef.current !== id) return;
        setError(toDithError(err));
        setLoading(false);
      },
    );

    return () => {
      if (runIdRef.current === id) runIdRef.current++;
    };
  }, [input, optionsKey, enabled, worker, keepPreviousResult, tick]);

  return { result, loading, error, reload };
}

/**
 * Render a procedural dithered pattern reactively in React (`sphere`, `mesh`, `waves`, `plasma`, etc.).
 */
export function useGenerate(
  kind: Generator | null | undefined,
  options?: GenerateOptions,
  config: UseDitherConfig = {},
): UseDitherState {
  const { enabled = true, worker, keepPreviousResult = true } = config;
  const [result, setResult] = useState<DitherResult | null>(null);
  const [loading, setLoading] = useState<boolean>(false);
  const [error, setError] = useState<DithError | null>(null);
  const [tick, setTick] = useState<number>(0);

  const optionsKey = stableOptionsKey(options);
  const optionsRef = useRef<GenerateOptions | undefined>(options);
  optionsRef.current = options;

  const runIdRef = useRef<number>(0);

  const reload = useCallback((): void => {
    setTick((n) => n + 1);
  }, []);

  useEffect(() => {
    if (!enabled || kind === null || kind === undefined) {
      setLoading(false);
      if (kind === null || kind === undefined) {
        setResult(null);
        setError(null);
      }
      return;
    }

    const id = ++runIdRef.current;
    setLoading(true);
    setError(null);
    if (!keepPreviousResult) setResult(null);

    const run = worker ? worker.generate(kind, optionsRef.current) : generate(kind, optionsRef.current);
    run.then(
      (out) => {
        if (runIdRef.current !== id) return;
        setResult(out);
        setError(null);
        setLoading(false);
      },
      (err: unknown) => {
        if (runIdRef.current !== id) return;
        setError(toDithError(err));
        setLoading(false);
      },
    );

    return () => {
      if (runIdRef.current === id) runIdRef.current++;
    };
  }, [kind, optionsKey, enabled, worker, keepPreviousResult, tick]);

  return { result, loading, error, reload };
}
