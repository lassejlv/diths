import { useEffect, useRef, useState, type CanvasHTMLAttributes, type ImgHTMLAttributes, type ReactElement, type ReactNode } from "react";
import type { DithError, DitherOptions, DitherResult, DithWorker, Format, GenerateOptions, Generator, Input, Preset } from "../index.ts";
import { toDithError } from "../errors.ts";
import { useDither, useGenerate } from "./hooks.ts";

/** Shared rendering props for `<DitherCanvas />` and `<DitherImage />`. */
export interface DitherBaseProps {
  /** Image input to dither (URL, `Blob`/`File`, `ImageData`, `HTMLImageElement`, `Uint8Array`, etc.). */
  src?: Input | null;
  /** Procedural generator to render instead of `src` (`"sphere"`, `"mesh"`, `"waves"`, ...). */
  pattern?: Generator | null;
  /** Dithering or generator options, or a preset name (e.g. `"risograph"`). */
  options?: DitherOptions | GenerateOptions | Preset;
  /** Optional Web Worker created with `connectWorker()` to run off the main thread. */
  worker?: DithWorker;
  /** Keep the previous frame visible while a new render is in flight (default `true`). */
  keepPreviousResult?: boolean;
  /** Called whenever a render finishes. */
  onResult?: (result: DitherResult) => void;
  /** Called if rendering or encoding fails. */
  onError?: (error: DithError) => void;
}

/** Props for `<DitherCanvas />`. */
export interface DitherCanvasProps extends DitherBaseProps, Omit<CanvasHTMLAttributes<HTMLCanvasElement>, "onError"> {
  /** Integer display scale passed to `result.drawTo(canvas, { scale })` (default `1`). */
  scale?: number;
}

/** Props for `<DitherImage />`. */
export interface DitherImageProps extends DitherBaseProps, Omit<ImgHTMLAttributes<HTMLImageElement>, "src" | "onError"> {
  /** Output image format used for the `<img>` source (default `"png"`). */
  format?: Format;
  /** Rendered while the first image is still being dithered. */
  fallback?: ReactNode;
}

function useDitherOrGenerate(props: DitherBaseProps): {
  result: DitherResult | null;
  loading: boolean;
  error: DithError | null;
} {
  const isPattern = props.pattern !== undefined && props.pattern !== null;
  const ditherState = useDither(isPattern ? null : props.src, isPattern ? undefined : (props.options as DitherOptions | Preset | undefined), {
    enabled: !isPattern,
    worker: props.worker,
    keepPreviousResult: props.keepPreviousResult,
  });
  const generateState = useGenerate(
    isPattern ? props.pattern : null,
    isPattern ? (typeof props.options === "string" ? { preset: props.options } : (props.options as GenerateOptions | undefined)) : undefined,
    {
      enabled: isPattern,
      worker: props.worker,
      keepPreviousResult: props.keepPreviousResult,
    },
  );
  return isPattern ? generateState : ditherState;
}

/**
 * Renders a dithered image or procedural pattern directly onto a `<canvas>` via `result.drawTo()`,
 * avoiding PNG encoding round trips for fast interactive updates.
 */
export function DitherCanvas(props: DitherCanvasProps): ReactElement {
  const { src, pattern, options, worker, keepPreviousResult, onResult, onError, scale = 1, style, ...canvasProps } = props;
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const onResultRef = useRef(onResult);
  const onErrorRef = useRef(onError);
  onResultRef.current = onResult;
  onErrorRef.current = onError;

  const { result, error } = useDitherOrGenerate({ src, pattern, options, worker, keepPreviousResult });

  useEffect(() => {
    if (error) onErrorRef.current?.(error);
  }, [error]);

  useEffect(() => {
    if (!result) return;
    if (canvasRef.current) {
      result.drawTo(canvasRef.current, { scale });
    }
    onResultRef.current?.(result);
  }, [result, scale]);

  return <canvas ref={canvasRef} style={{ imageRendering: "pixelated", ...style }} {...canvasProps} />;
}

/**
 * Renders a dithered image or procedural pattern into an `<img>` element, encoding to a Blob URL
 * (automatically revoked on cleanup) or `data:` URL.
 */
export function DitherImage(props: DitherImageProps): ReactElement | null {
  const { src, pattern, options, worker, keepPreviousResult, onResult, onError, format = "png", fallback = null, alt = "", style, ...imgProps } = props;
  const [url, setUrl] = useState<string | null>(null);
  const onResultRef = useRef(onResult);
  const onErrorRef = useRef(onError);
  onResultRef.current = onResult;
  onErrorRef.current = onError;

  const { result, error } = useDitherOrGenerate({ src, pattern, options, worker, keepPreviousResult });

  useEffect(() => {
    if (error) onErrorRef.current?.(error);
  }, [error]);

  useEffect(() => {
    if (!result) {
      setUrl(null);
      return;
    }

    let cancelled = false;
    let objectUrl: string | null = null;
    const canObjectUrl = typeof URL !== "undefined" && typeof URL.createObjectURL === "function";

    const encodePromise = canObjectUrl
      ? result.toBlob(format).then((blob) => {
          objectUrl = URL.createObjectURL(blob);
          return objectUrl;
        })
      : result.toDataURL(format);

    encodePromise.then(
      (nextUrl) => {
        if (cancelled) {
          if (objectUrl) URL.revokeObjectURL(objectUrl);
          return;
        }
        setUrl(nextUrl);
        onResultRef.current?.(result);
      },
      (err: unknown) => {
        if (!cancelled) onErrorRef.current?.(toDithError(err));
      },
    );

    return () => {
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [result, format]);

  if (!url) return fallback !== null ? <>{fallback}</> : null;
  return <img src={url} alt={alt} width={result?.width} height={result?.height} style={{ imageRendering: "pixelated", ...style }} {...imgProps} />;
}
