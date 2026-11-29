import React, { useState, useRef, useEffect } from 'react';
import { clampSplitRatio, computePaneWidths } from './split-utils.js';

type BlendMode = 'normal' | 'difference' | 'overlay';

export interface SplitViewProps {
  left: React.ReactNode;
  right: React.ReactNode;
  splitRatio?: number;
  overlayMode?: boolean;
  /** Initial overlay opacity; the overlay toolbar changes it afterwards. */
  overlayOpacity?: number;
  /** Initial overlay blend mode; the overlay toolbar changes it afterwards. */
  blendMode?: BlendMode;
  zoom?: number;
  onSplitRatioChange?: (ratio: number) => void;
  onOverlayModeChange?: (overlay: boolean) => void;
  className?: string;
  style?: React.CSSProperties;
}

export function SplitView({
  left,
  right,
  splitRatio: propSplitRatio,
  overlayMode: propOverlayMode,
  overlayOpacity = 0.75,
  blendMode = 'normal',
  zoom = 1,
  onSplitRatioChange,
  onOverlayModeChange,
  className = '',
  style
}: SplitViewProps): React.JSX.Element {
  const containerRef = useRef<HTMLDivElement>(null);
  const [internalRatio, setInternalRatio] = useState(propSplitRatio ?? 0.5);
  const [internalOverlay, setInternalOverlay] = useState(propOverlayMode ?? false);
  const [currentOpacity, setCurrentOpacity] = useState(overlayOpacity);
  const [currentBlend, setCurrentBlend] = useState<BlendMode>(blendMode);
  const [isDragging, setIsDragging] = useState(false);

  // Synchronize internal state when controlled props change
  useEffect(() => {
    if (propSplitRatio !== undefined) {
      setInternalRatio(propSplitRatio);
    }
  }, [propSplitRatio]);

  useEffect(() => {
    if (propOverlayMode !== undefined) {
      setInternalOverlay(propOverlayMode);
    }
  }, [propOverlayMode]);

  const currentRatio = propSplitRatio !== undefined ? propSplitRatio : internalRatio;
  const currentOverlay = propOverlayMode !== undefined ? propOverlayMode : internalOverlay;

  const widths = computePaneWidths(currentRatio);

  // Drag listeners managed with proper useEffect cleanup
  useEffect(() => {
    if (!isDragging) return;

    const onMouseMove = (moveEvent: MouseEvent) => {
      if (!containerRef.current) return;
      const rect = containerRef.current.getBoundingClientRect();
      if (rect.width <= 0) return;
      const newRatio = clampSplitRatio((moveEvent.clientX - rect.left) / rect.width);
      setInternalRatio(newRatio);
      onSplitRatioChange?.(newRatio);
    };

    const onMouseUp = () => {
      setIsDragging(false);
    };

    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('mouseup', onMouseUp);

    return () => {
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('mouseup', onMouseUp);
    };
  }, [isDragging, onSplitRatioChange]);

  const handleMouseDown = (e: React.MouseEvent) => {
    e.preventDefault();
    setIsDragging(true);
  };

  const handlePresetSelect = (ratio: number) => {
    setInternalRatio(ratio);
    onSplitRatioChange?.(ratio);
  };

  const handleExitOverlay = () => {
    setInternalOverlay(false);
    onOverlayModeChange?.(false);
  };

  // Scaled stage shared by the overlay and both side-by-side panes.
  const stageStyle: React.CSSProperties = {
    position: 'absolute',
    top: 0,
    left: zoom === 1 ? 0 : `${(100 - 100 / zoom) / 2}%`,
    width: zoom === 1 ? '100%' : `${100 / zoom}%`,
    height: zoom === 1 ? '100%' : `${100 / zoom}%`,
    transform: zoom === 1 ? undefined : `scale(${zoom})`,
    transformOrigin: zoom === 1 ? undefined : 'top center'
  };

  // If in overlay mode and right pane is a React component (not a raw host DOM element like 'div'),
  // pass overlayMode: true so XRayPane can activate transparent background
  const rightChild = React.isValidElement(right) && currentOverlay && typeof right.type !== 'string'
    ? React.cloneElement(right as React.ReactElement<{ overlayMode?: boolean }>, {
        overlayMode: true
      })
    : right;

  // Render Overlay Mode
  if (currentOverlay) {
    return (
      <div
        ref={containerRef}
        className={`anwc-split-overlay-container ${className}`.trim()}
        data-testid="split-overlay-container"
        style={{
          position: 'relative',
          width: '100%',
          height: '100%',
          overflow: 'hidden',
          backgroundColor: 'var(--anwc-bg)',
          ...style
        }}
      >
        {/* Scaled overlay canvas stage */}
        <div className="anwc-overlay-stage" style={stageStyle}>
          {/* Base Layer: Ground Truth */}
          <div
            className="anwc-overlay-base"
            style={{
              position: 'relative',
              width: '100%',
              height: '100%'
            }}
          >
            {left}
          </div>

          {/* Superimposed Layer: X-Ray Canvas */}
          <div
            className="anwc-overlay-layer"
            style={{
              position: 'absolute',
              top: 0,
              left: 0,
              width: '100%',
              height: '100%',
              opacity: currentOpacity,
              mixBlendMode: currentBlend,
              pointerEvents: 'auto'
            }}
          >
            {rightChild}
          </div>
        </div>

        {/* Floating Overlay Mode Controls Toolbar */}
        <div
          className="anwc-overlay-toolbar"
          data-testid="overlay-toolbar"
        >
          <span style={{ fontWeight: 600 }}>Overlay Mode</span>

          <label style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
            <span>Opacity:</span>
            <input
              type="range"
              min="0"
              max="1"
              step="0.05"
              value={currentOpacity}
              onChange={(e) => setCurrentOpacity(parseFloat(e.target.value))}
              style={{ width: '90px', cursor: 'pointer' }}
            />
            <span style={{ fontFamily: 'monospace', width: '32px' }}>{Math.round(currentOpacity * 100)}%</span>
          </label>

          <label style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
            <span>Blend:</span>
            <select
              value={currentBlend}
              onChange={(e) => setCurrentBlend(e.target.value as BlendMode)}
            >
              <option value="normal">Normal</option>
              <option value="difference">Difference</option>
              <option value="overlay">Overlay</option>
            </select>
          </label>

          <button
            type="button"
            onClick={handleExitOverlay}
            className="anwc-btn"
          >
            Exit Overlay
          </button>
        </div>
      </div>
    );
  }

  const presets: Array<[ratio: number, label: string]> = [[0.5, '50/50'], [0.7, '70/30'], [0.3, '30/70']];

  // Render Side-by-Side Split View
  return (
    <div
      ref={containerRef}
      className={`anwc-split-view ${className}`.trim()}
      data-testid="split-view"
      style={{
        position: 'relative',
        display: 'flex',
        flexDirection: 'row',
        width: '100%',
        height: '100%',
        overflow: 'hidden',
        backgroundColor: 'var(--anwc-bg)',
        userSelect: isDragging ? 'none' : 'auto',
        ...style
      }}
    >
      {/* Left Pane (Ground Truth) */}
      <div
        className="anwc-split-pane anwc-split-pane-left"
        data-testid="split-pane-left"
        style={{
          width: widths.left,
          height: '100%',
          position: 'relative',
          overflow: 'hidden',
          pointerEvents: isDragging ? 'none' : 'auto'
        }}
      >
        <span className="anwc-pane-caption">Live page</span>
        <div className="anwc-split-pane-inner" style={stageStyle}>
          {left}
        </div>
      </div>

      {/* Draggable Divider */}
      <div
        className="anwc-split-divider"
        data-testid="split-divider"
        onMouseDown={handleMouseDown}
        data-dragging={isDragging}
        title="Drag to resize panes"
      >
        <div className="anwc-divider-handle" />

        <div className="anwc-divider-presets">
          {presets.map(([ratio, label]) => (
            <button
              key={label}
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                handlePresetSelect(ratio);
              }}
              title={`${label.replace('/', ' / ')} Split`}
              aria-pressed={currentRatio === ratio}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {/* Right Pane (X-Ray Canvas) */}
      <div
        className="anwc-split-pane anwc-split-pane-right"
        data-testid="split-pane-right"
        style={{
          width: widths.right,
          height: '100%',
          position: 'relative',
          overflow: 'hidden',
          pointerEvents: isDragging ? 'none' : 'auto'
        }}
      >
        <span className="anwc-pane-caption">What ANWC measured</span>
        <div className="anwc-split-pane-inner" style={stageStyle}>
          {rightChild}
        </div>
      </div>
    </div>
  );
}
