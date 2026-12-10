import {
  forwardRef, useEffect, useImperativeHandle, useRef, useState,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { Eraser, PenLine } from 'lucide-react';

export interface SignaturePadHandle {
  /** PNG em data URL, ou null se ainda não houver assinatura. */
  getDataUrl: () => string | null;
  clear: () => void;
  hasSignature: () => boolean;
}

export interface SignaturePadProps {
  /** Chamado sempre que a assinatura aparece ou é limpa. */
  onChange?: (hasSignature: boolean) => void;
  label?: string;
  hint?: string;
  height?: number;
}

/**
 * Quadro de assinatura (dedo, caneta ou mouse) via Pointer Events.
 * Fundo champagne claro e traço dourado escuro para ficar legível no PDF.
 * `touch-action: none` impede a página de rolar enquanto assina.
 */
export const SignaturePad = forwardRef<SignaturePadHandle, SignaturePadProps>(
  function SignaturePad({ onChange, label = 'Sua assinatura', hint, height = 190 }, ref) {
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const drawingRef = useRef(false);
    const lastRef = useRef<{ x: number; y: number } | null>(null);
    const [has, setHas] = useState(false);
    const hasRef = useRef(false);

    const paintBackground = (ctx: CanvasRenderingContext2D, w: number, h: number) => {
      ctx.fillStyle = '#f7f0df';
      ctx.fillRect(0, 0, w, h);
      // Linha-guia discreta para assinar sobre ela.
      ctx.save();
      ctx.strokeStyle = 'rgba(163,127,62,.45)';
      ctx.lineWidth = 1;
      ctx.setLineDash([6, 6]);
      ctx.beginPath();
      ctx.moveTo(w * 0.06, h * 0.78);
      ctx.lineTo(w * 0.94, h * 0.78);
      ctx.stroke();
      ctx.restore();
    };

    const setup = () => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const rect = canvas.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 3);
      const w = Math.max(280, Math.round(rect.width));
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(height * dpr);
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      paintBackground(ctx, w, height);
    };

    useEffect(() => {
      setup();
      const onResize = () => { if (!hasRef.current) setup(); };
      window.addEventListener('resize', onResize);
      return () => window.removeEventListener('resize', onResize);
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [height]);

    const setHasBoth = (v: boolean) => {
      hasRef.current = v;
      setHas(v);
      onChange?.(v);
    };

    const clear = () => {
      setup();
      if (hasRef.current) setHasBoth(false);
      else onChange?.(false);
    };

    useImperativeHandle(ref, () => ({
      getDataUrl: () => (hasRef.current && canvasRef.current ? canvasRef.current.toDataURL('image/png') : null),
      clear,
      hasSignature: () => hasRef.current,
    }));

    const point = (e: ReactPointerEvent<HTMLCanvasElement>) => {
      const rect = e.currentTarget.getBoundingClientRect();
      // Canvas interno pode ter largura maior que a exibida após rotação;
      // normaliza para o sistema de coordenadas do desenho inicial.
      const scaleX = (canvasRef.current?.width ?? rect.width) / (Math.min(window.devicePixelRatio || 1, 3) * rect.width);
      return { x: (e.clientX - rect.left) * scaleX, y: e.clientY - rect.top };
    };

    const strokeStyle = (ctx: CanvasRenderingContext2D) => {
      ctx.strokeStyle = '#5c4212';
      ctx.fillStyle = '#5c4212';
      ctx.lineWidth = 2.6;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
    };

    const onPointerDown = (e: ReactPointerEvent<HTMLCanvasElement>) => {
      e.preventDefault();
      const canvas = canvasRef.current;
      const ctx = canvas?.getContext('2d');
      if (!canvas || !ctx) return;
      canvas.setPointerCapture(e.pointerId);
      drawingRef.current = true;
      const p = point(e);
      lastRef.current = p;
      strokeStyle(ctx);
      ctx.beginPath();
      ctx.arc(p.x, p.y, 1.3, 0, Math.PI * 2);
      ctx.fill();
      if (!hasRef.current) setHasBoth(true);
    };

    const onPointerMove = (e: ReactPointerEvent<HTMLCanvasElement>) => {
      if (!drawingRef.current) return;
      e.preventDefault();
      const ctx = canvasRef.current?.getContext('2d');
      const last = lastRef.current;
      if (!ctx || !last) return;
      const p = point(e);
      strokeStyle(ctx);
      ctx.beginPath();
      ctx.moveTo(last.x, last.y);
      ctx.lineTo(p.x, p.y);
      ctx.stroke();
      lastRef.current = p;
    };

    const endStroke = (e: ReactPointerEvent<HTMLCanvasElement>) => {
      drawingRef.current = false;
      lastRef.current = null;
      try { canvasRef.current?.releasePointerCapture(e.pointerId); } catch { /* já liberado */ }
    };

    return (
      <div>
        <div className="flex items-center justify-between gap-3 mb-2">
          <span className="field-label !mb-0 inline-flex items-center gap-1.5">
            <PenLine size={16} className="text-gold" aria-hidden /> {label}
          </span>
          <button type="button" className="btn-ghost !min-h-11 !px-3.5 text-sm" disabled={!has} onClick={clear}>
            <Eraser size={16} aria-hidden /> Limpar
          </button>
        </div>
        <div className="relative overflow-hidden" style={{ borderRadius: 'calc(var(--radius) * .75)', border: '1px solid var(--accent)' }}>
          <canvas
            ref={canvasRef}
            role="img"
            aria-label={`${label}: desenhe com o dedo, caneta ou mouse`}
            className="block w-full cursor-crosshair"
            style={{ height, touchAction: 'none', background: '#f7f0df' }}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={endStroke}
            onPointerCancel={endStroke}
            onPointerLeave={endStroke}
          />
          {!has && (
            <p aria-hidden className="absolute inset-x-0 top-[38%] text-center pointer-events-none font-script text-2xl"
              style={{ color: 'rgba(92,66,18,.78)' }}>
              assine aqui
            </p>
          )}
        </div>
        <p className="text-muted text-xs mt-2">
          {hint ?? 'Desenhe com o dedo, caneta ou mouse, como você assina no papel. Se errar, toque em Limpar e tente de novo.'}
        </p>
      </div>
    );
  },
);
