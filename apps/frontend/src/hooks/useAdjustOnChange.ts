import { useState } from "react";

/**
 * Adjust stored state during render when `key` changes.
 *
 * This is the React-recommended alternative to resetting or deriving state in
 * an effect (`react-hooks/set-state-in-effect`). React will re-render
 * immediately with the adjusted state before painting.
 *
 * `adjust` must only call state setters for this component. Do not use it for
 * subscriptions, DOM updates, or data fetching.
 */
export function useAdjustOnChange<T>(key: T, adjust: () => void): void {
  const [previous, setPrevious] = useState<{ key: T } | undefined>(undefined);
  if (previous === undefined || !Object.is(previous.key, key)) {
    setPrevious({ key });
    adjust();
  }
}
