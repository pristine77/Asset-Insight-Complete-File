"use client";

import React, { useCallback, useEffect, useRef } from "react";

/**
 * Draw-your-signature box. First used by the Asset preview (signature saved per
 * report as appraiser_signature_data_url); the Salvage preview uses it too
 * (owner, 2026-12-05: "E-signature like Asset Appraisal? ... Yes, add it").
 */

type SignaturePadProps = {
  value?: string;
  disabled?: boolean;
  onChange: (value: string | null) => void;
  /** The line under the title: where this signature is printed. */
  description?: string;
  /** The line under the box once a signature is drawn, and while it is empty. */
  signedText?: string;
  emptyText?: string;
};

const SIGNATURE_CANVAS_WIDTH = 900;
const SIGNATURE_CANVAS_HEIGHT = 260;

export default function AppraiserSignaturePad({
  value,
  disabled,
  onChange,
  description = "This signature is added to the DOCX appraisal signature areas.",
  signedText = "Saved signature ready for DOCX generation.",
  emptyText = "Draw inside the box, then save and generate files.",
}: SignaturePadProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const pointerRef = useRef<number | null>(null);
  const canvasValueRef = useRef<string | undefined>(undefined);
  const loadingRef = useRef(false);
  const lastPointRef = useRef<{ x: number; y: number } | null>(null);

  const clearCanvas = useCallback(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx || (value === canvasValueRef.current && !loadingRef.current)) return;

    pointerRef.current = null;
    lastPointRef.current = null;
    clearCanvas();
    canvasValueRef.current = value;
    loadingRef.current = Boolean(value);
    if (!value) return;

    const image = new window.Image();
    image.onload = () => {
      ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
      loadingRef.current = false;
    };
    image.onerror = () => { loadingRef.current = false; };
    image.src = value;
    return () => { image.onload = null; image.onerror = null; };
  }, [clearCanvas, value]);

  const getCanvasPoint = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    return {
      x: ((event.clientX - rect.left) / rect.width) * canvas.width,
      y: ((event.clientY - rect.top) / rect.height) * canvas.height,
    };
  };

  const handlePointerDown = (event: React.PointerEvent<HTMLCanvasElement>) => {
    if (disabled || loadingRef.current || pointerRef.current !== null || event.button !== 0) return;
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    const point = getCanvasPoint(event);
    if (!canvas || !ctx || !point) return;

    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    pointerRef.current = event.pointerId;
    lastPointRef.current = point;

    ctx.fillStyle = "#111827";
    ctx.beginPath();
    ctx.arc(point.x, point.y, 2.2, 0, Math.PI * 2);
    ctx.fill();
  };

  const handlePointerMove = (event: React.PointerEvent<HTMLCanvasElement>) => {
    if (disabled || pointerRef.current !== event.pointerId) return;
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    const point = getCanvasPoint(event);
    const lastPoint = lastPointRef.current;
    if (!canvas || !ctx || !point || !lastPoint) return;

    event.preventDefault();
    ctx.strokeStyle = "#111827";
    ctx.lineWidth = 4;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.beginPath();
    ctx.moveTo(lastPoint.x, lastPoint.y);
    ctx.lineTo(point.x, point.y);
    ctx.stroke();
    lastPointRef.current = point;
  };

  const finishDrawing = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (pointerRef.current !== event.pointerId || !canvas) return;
    pointerRef.current = null;
    lastPointRef.current = null;
    const signature = canvas.toDataURL("image/png");
    // The parent echoes each finished stroke. Keep its pixels on the canvas
    // so image decoding cannot erase another stroke that starts immediately.
    canvasValueRef.current = signature;
    onChange(signature);
  };

  const handleClear = () => {
    if (disabled) return;
    clearCanvas();
    pointerRef.current = null;
    lastPointRef.current = null;
    onChange(null);
  };

  return (
    <div className="rounded-xl border border-[var(--app-border)] bg-[var(--app-panel)] p-3 shadow-sm">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <div>
          <label className="block text-xs sm:text-sm font-semibold text-[var(--app-text)]">
            Appraiser Signature
          </label>
          <p className="mt-0.5 text-xs text-[var(--app-text-muted)]">
            {description}
          </p>
        </div>
        <button
          type="button"
          onClick={handleClear}
          disabled={disabled || !value}
          className="app-button app-button--secondary !min-h-8 !px-3 !py-1 !text-xs"
        >
          Clear
        </button>
      </div>
      <canvas
        ref={canvasRef}
        width={SIGNATURE_CANVAS_WIDTH}
        height={SIGNATURE_CANVAS_HEIGHT}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={finishDrawing}
        onPointerCancel={finishDrawing}
        onLostPointerCapture={finishDrawing}
        className={`h-40 w-full touch-none rounded-lg border border-dashed border-[var(--app-control-border)] bg-white ${
          disabled ? "cursor-not-allowed opacity-60" : "cursor-crosshair"
        }`}
        aria-label="Draw appraiser signature"
      />
      <p className="mt-2 text-xs text-[var(--app-text-muted)]">
        {value ? signedText : emptyText}
      </p>
    </div>
  );
}
