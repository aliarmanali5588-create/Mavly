"use client";

import * as LottieReact from "lottie-react";
import { useCallback, useEffect, useRef, useState } from "react";
import type { LottieRefCurrentProps } from "lottie-react";
import { cn } from "./utils/cn";
import { spiralFastData, spiralSlowData } from "./spiral-loader-data";

// `lottie-react` ships a default export, but depending on how the bundler
// resolves its CJS/UMD build the module can arrive as a namespace object
// (or a double-wrapped { default } object). Resolve the actual component so
// <Lottie /> is never rendered as a plain object (React error #130).
type LottieComponent = React.ComponentType<Record<string, unknown>>;

function resolveLottie(): LottieComponent | null {
  const mod = LottieReact as unknown as Record<string, unknown>;
  const candidates = [mod.default, mod.Lottie, (mod.default as Record<string, unknown> | undefined)?.default];
  for (const candidate of candidates) {
    if (typeof candidate === "function") return candidate as LottieComponent;
  }
  return null;
}

const Lottie = resolveLottie();

const FAST_REPEATS = 4;
const SLOW_REPEATS = 2;

export type SpiralLoaderProps = {
  size?: number;
  className?: string;
};

export function SpiralLoader({ size = 16, className }: SpiralLoaderProps) {
  const [isMounted, setIsMounted] = useState(false);
  const [phase, setPhase] = useState<"fast" | "slow">("fast");
  const repeatCountRef = useRef(0);
  const fastRef = useRef<LottieRefCurrentProps | null>(null);
  const slowRef = useRef<LottieRefCurrentProps | null>(null);
  const [isDark, setIsDark] = useState(() =>
    typeof document !== "undefined"
      ? document.documentElement.getAttribute("data-theme") === "dark" ||
        document.documentElement.classList.contains("dark")
      : false,
  );

  useEffect(() => {
    setIsMounted(true);
    const root = document.documentElement;
    const syncTheme = () => {
      setIsDark(
        root.getAttribute("data-theme") === "dark" ||
          root.classList.contains("dark"),
      );
    };
    syncTheme();
    const observer = new MutationObserver(syncTheme);
    observer.observe(root, {
      attributes: true,
      attributeFilter: ["data-theme", "class"],
    });
    return () => observer.disconnect();
  }, []);

  const startFastPhase = useCallback(() => {
    repeatCountRef.current = 0;
    setPhase("fast");
    slowRef.current?.stop();
    fastRef.current?.goToAndPlay(0, true);
  }, []);

  const startSlowPhase = useCallback(() => {
    repeatCountRef.current = 0;
    setPhase("slow");
    fastRef.current?.stop();
    slowRef.current?.goToAndPlay(0, true);
  }, []);

  const handleFastComplete = useCallback(() => {
    repeatCountRef.current += 1;
    if (repeatCountRef.current < FAST_REPEATS) {
      fastRef.current?.goToAndPlay(0, true);
    } else {
      startSlowPhase();
    }
  }, [startSlowPhase]);

  const handleSlowComplete = useCallback(() => {
    repeatCountRef.current += 1;
    if (repeatCountRef.current < SLOW_REPEATS) {
      slowRef.current?.goToAndPlay(0, true);
    } else {
      startFastPhase();
    }
  }, [startFastPhase]);

  if (!isMounted) return null;
  const needsInvert = !isDark;

  // If the Lottie component could not be resolved, fall back to a CSS spinner
  // rather than rendering an invalid element type.
  if (!Lottie) {
    return (
      <div
        className={cn("relative shrink-0", className)}
        style={{ width: size, height: size }}
      >
        <div
          className="h-full w-full animate-spin rounded-full border-2 border-current border-t-transparent opacity-60"
          aria-hidden="true"
        />
      </div>
    );
  }

  return (
    <div
      className={cn("relative shrink-0", className)}
      style={{ width: size, height: size }}
    >
      <div
        className={cn(
          "absolute inset-0 transition-opacity duration-75",
          needsInvert && "invert",
          phase === "fast" ? "opacity-100" : "opacity-0",
        )}
      >
        <Lottie
          lottieRef={fastRef}
          animationData={spiralFastData}
          loop={false}
          autoplay={true}
          onComplete={handleFastComplete}
          style={{ width: "100%", height: "100%" }}
        />
      </div>
      <div
        className={cn(
          "absolute inset-0 transition-opacity duration-75",
          needsInvert && "invert",
          phase === "slow" ? "opacity-100" : "opacity-0",
        )}
      >
        <Lottie
          lottieRef={slowRef}
          animationData={spiralSlowData}
          loop={false}
          autoplay={false}
          onComplete={handleSlowComplete}
          style={{ width: "100%", height: "100%" }}
        />
      </div>
    </div>
  );
}
