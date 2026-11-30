export interface Dimensions {
  width: number;
  height: number;
}

/**
 * Clamps a split ratio between min and max bounds (default 0.1 to 0.9)
 * and rounds to 2 decimal places.
 */
export function clampSplitRatio(ratio: number, min = 0.1, max = 0.9): number {
  if (typeof ratio !== 'number' || Number.isNaN(ratio)) {
    return 0.5;
  }
  const clamped = Math.max(min, Math.min(max, ratio));
  return Math.round(clamped * 100) / 100;
}

/** CSS percentage widths for the left and right panes of the side-by-side view. */
export function computePaneWidths(splitRatio: number): { left: string; right: string } {
  const leftPercent = Math.round(clampSplitRatio(splitRatio) * 100);
  return {
    left: `${leftPercent}%`,
    right: `${100 - leftPercent}%`
  };
}

/**
 * Calculates optimal zoom factor (fit zoom) so that a target viewport fits within
 * container bounds with specified padding.
 */
export function computeFitZoom(
  viewport: Dimensions,
  container: Dimensions,
  padding = 32
): number {
  if (
    viewport.width <= 0 ||
    viewport.height <= 0 ||
    container.width <= 0 ||
    container.height <= 0
  ) {
    return 1;
  }
  const availableWidth = Math.max(container.width - padding * 2, 40);
  const availableHeight = Math.max(container.height - padding * 2, 40);
  const scaleX = availableWidth / viewport.width;
  const scaleY = availableHeight / viewport.height;
  const rawFit = Math.min(scaleX, scaleY);
  // Cap at 1.0 (do not upscale past 100% on huge displays unless requested) and min 0.1
  const clamped = Math.max(0.1, Math.min(1.0, rawFit));
  return Math.round(clamped * 100) / 100;
}
