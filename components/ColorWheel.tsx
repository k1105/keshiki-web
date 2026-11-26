"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { GLAZE_COLORS, type GlazeColor } from "@/lib/colors";

const SIZE = 320;
const CX = SIZE / 2;
const CY = SIZE / 2;
const MAX_RADIUS = CX - 18;
// プレビュー (ツールチップ) の中心を載せる円の半径。円盤の縁のすぐ外に収まる距離
const TOOLTIP_RADIUS = CX + 58;

type Filter = "all" | "light" | "medium" | "dark";

type WheelPoint = {
  color: GlazeColor;
  X: number;
  Y: number;
  Z: number;
  projX: number;
  projY: number;
  depth: number;
};

// 明度フィルタは円盤の上下左右に置く（上 = 明るめ、下 = 暗め）
const FILTERS: Filter[] = ["light", "medium", "dark", "all"];

function matchesFilter(p: WheelPoint, filter: Filter) {
  if (filter === "all") return true;
  if (filter === "light") return p.color.hsl.l > 60;
  if (filter === "medium") return p.color.hsl.l >= 30 && p.color.hsl.l <= 60;
  if (filter === "dark") return p.color.hsl.l < 30;
  return true;
}

export default function ColorWheel({
  selected,
  onSelect,
  labels,
}: {
  selected: GlazeColor | null;
  onSelect: (c: GlazeColor) => void;
  labels: Record<Filter, string>;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const tooltipRef = useRef<HTMLDivElement>(null);
  const [filter, setFilter] = useState<Filter>("all");

  // HSL 二重円錐空間の 3D 座標（明度の両端で半径が 0 に収束する）
  const points = useMemo<WheelPoint[]>(
    () =>
      GLAZE_COLORS.map((c) => {
        const lightnessScale = 1 - Math.abs(c.hsl.l - 50) / 50;
        const r = (c.hsl.s / 100) * lightnessScale * MAX_RADIUS;
        const angleRad = (c.hsl.h * Math.PI) / 180;
        return {
          color: c,
          X: r * Math.sin(angleRad),
          Y: (c.hsl.l - 50) * 2.2,
          Z: r * Math.cos(angleRad),
          projX: 0,
          projY: 0,
          depth: 0,
        };
      }),
    []
  );

  // 回転状態はドラッグ操作で連続的に変わるため ref で保持する
  const rotRef = useRef({ x: -0.3, y: 0.8 });
  const dragRef = useRef({
    dragging: false,
    lastX: 0,
    lastY: 0,
    totalDist: 0,
  });
  const hoveredRef = useRef<WheelPoint | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    const tooltip = tooltipRef.current;
    if (!canvas || !tooltip) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const selectedPoint =
      points.find((p) => p.color.id === selected?.id) ?? null;

    function projectPoints() {
      const { x: rotX, y: rotY } = rotRef.current;
      points.forEach((p) => {
        const x1 = p.X * Math.cos(rotY) - p.Z * Math.sin(rotY);
        const z1 = p.X * Math.sin(rotY) + p.Z * Math.cos(rotY);
        const y2 = p.Y * Math.cos(rotX) - z1 * Math.sin(rotX);
        const z2 = p.Y * Math.sin(rotX) + z1 * Math.cos(rotX);
        p.projX = CX + x1;
        p.projY = CY - y2;
        p.depth = z2;
      });
    }

    function drawWireframe(c: CanvasRenderingContext2D) {
      const { x: rotX, y: rotY } = rotRef.current;
      const topProjY = CY - 110 * Math.cos(rotX);
      const botProjY = CY + 110 * Math.cos(rotX);

      c.beginPath();
      c.moveTo(CX, topProjY);
      c.lineTo(CX, botProjY);
      c.strokeStyle = "rgba(31, 29, 26, 0.08)";
      c.lineWidth = 1;
      c.setLineDash([4, 4]);
      c.stroke();
      c.setLineDash([]);

      c.beginPath();
      const steps = 40;
      for (let i = 0; i <= steps; i++) {
        const angle = (i * 2 * Math.PI) / steps;
        const wx = MAX_RADIUS * Math.sin(angle);
        const wz = MAX_RADIUS * Math.cos(angle);
        const x1 = wx * Math.cos(rotY) - wz * Math.sin(rotY);
        const z1 = wx * Math.sin(rotY) + wz * Math.cos(rotY);
        const y2 = -z1 * Math.sin(rotX);
        const px = CX + x1;
        const py = CY - y2;
        if (i === 0) c.moveTo(px, py);
        else c.lineTo(px, py);
      }
      c.strokeStyle = "rgba(31, 29, 26, 0.05)";
      c.lineWidth = 1;
      c.stroke();
    }

    function drawWheel() {
      if (!ctx) return;
      projectPoints();
      ctx.clearRect(0, 0, SIZE, SIZE);
      drawWireframe(ctx);

      const hovered = hoveredRef.current;
      const sorted = [...points].sort((a, b) => a.depth - b.depth);

      sorted.forEach((p) => {
        const isFiltered = matchesFilter(p, filter);
        const t = (p.depth + 130) / 260;
        const depthFactor = Math.max(0.1, Math.min(1.0, t));

        if (isFiltered) {
          if (p === selectedPoint || p === hovered) return;
          ctx.beginPath();
          const size = 1.8 + depthFactor * 2.5;
          ctx.arc(p.projX, p.projY, size, 0, 2 * Math.PI);
          ctx.fillStyle = p.color.hex;
          ctx.fill();
          ctx.lineWidth = 0.5;
          ctx.strokeStyle = `rgba(255, 255, 255, ${0.25 + depthFactor * 0.45})`;
          ctx.stroke();
        } else {
          ctx.beginPath();
          ctx.arc(p.projX, p.projY, 1.5, 0, 2 * Math.PI);
          ctx.fillStyle = p.color.hex + "10";
          ctx.fill();
        }
      });

      if (hovered && matchesFilter(hovered, filter)) {
        ctx.beginPath();
        ctx.arc(hovered.projX, hovered.projY, 7, 0, 2 * Math.PI);
        ctx.fillStyle = hovered.color.hex;
        ctx.fill();
        ctx.lineWidth = 2;
        ctx.strokeStyle = "#ffffff";
        ctx.stroke();

        ctx.beginPath();
        ctx.arc(hovered.projX, hovered.projY, 9, 0, 2 * Math.PI);
        ctx.lineWidth = 1;
        ctx.strokeStyle = "rgba(0, 0, 0, 0.4)";
        ctx.stroke();
      }

      if (selectedPoint) {
        ctx.beginPath();
        ctx.arc(selectedPoint.projX, selectedPoint.projY, 8, 0, 2 * Math.PI);
        ctx.fillStyle = selectedPoint.color.hex;
        ctx.fill();
        ctx.lineWidth = 2.5;
        ctx.strokeStyle = "#1f1d1a";
        ctx.stroke();

        ctx.beginPath();
        ctx.arc(selectedPoint.projX, selectedPoint.projY, 5, 0, 2 * Math.PI);
        ctx.lineWidth = 1.5;
        ctx.strokeStyle = "#ffffff";
        ctx.stroke();
      }
    }

    function updateTooltip(point: WheelPoint | null) {
      if (!tooltip) return;
      if (point) {
        // プレビューは点のそばに出さず、円盤の外周 (同心円上) に拘束する。
        // 中心から見た点の方向へ出すので、カーソルや周りの点に重ならない
        const dx = point.projX - CX;
        const dy = point.projY - CY;
        const dist = Math.hypot(dx, dy);
        // 中心ちょうどの点は方向が決まらないので真上に出す
        const ux = dist < 1 ? 0 : dx / dist;
        const uy = dist < 1 ? -1 : dy / dist;
        tooltip.style.left = `${((CX + ux * TOOLTIP_RADIUS) / SIZE) * 100}%`;
        tooltip.style.top = `${((CY + uy * TOOLTIP_RADIUS) / SIZE) * 100}%`;
        tooltip.classList.add("active");
        const swatch = tooltip.querySelector<HTMLElement>(".tooltip-swatch");
        if (swatch) swatch.style.backgroundColor = point.color.hex;
        const idEl = tooltip.querySelector(".tooltip-id");
        if (idEl) idEl.textContent = point.color.id;
        const hexEl = tooltip.querySelector(".tooltip-hex");
        if (hexEl) hexEl.textContent = point.color.hex.toUpperCase();
      } else {
        tooltip.classList.remove("active");
      }
    }

    function getClosestPoint(
      mx: number,
      my: number,
      maxDist = 8
    ): WheelPoint | null {
      let closest: WheelPoint | null = null;
      let minDist = maxDist;
      points.forEach((p) => {
        if (!matchesFilter(p, filter)) return;
        const dist = Math.hypot(p.projX - mx, p.projY - my);
        if (dist < minDist) {
          minDist = dist;
          closest = p;
        }
      });
      return closest;
    }

    // 表示サイズは CSS で伸縮するため、ポインタ座標を描画座標 (SIZE 基準) に換算する
    const toLocal = (e: MouseEvent) => {
      const rect = canvas.getBoundingClientRect();
      const k = SIZE / rect.width;
      return {
        mx: (e.clientX - rect.left) * k,
        my: (e.clientY - rect.top) * k,
      };
    };

    const onMouseDown = (e: MouseEvent) => {
      dragRef.current = {
        dragging: true,
        lastX: e.clientX,
        lastY: e.clientY,
        totalDist: 0,
      };
    };

    const onMouseMove = (e: MouseEvent) => {
      const drag = dragRef.current;
      if (!drag.dragging) {
        const { mx, my } = toLocal(e);
        const prevHovered = hoveredRef.current;
        hoveredRef.current = getClosestPoint(mx, my, 10);
        if (hoveredRef.current !== prevHovered) {
          drawWheel();
          updateTooltip(hoveredRef.current);
        }
        return;
      }

      const dx = e.clientX - drag.lastX;
      const dy = e.clientY - drag.lastY;
      rotRef.current.y += dx * 0.007;
      rotRef.current.x += dy * 0.007;
      rotRef.current.x = Math.max(
        -Math.PI / 2.2,
        Math.min(Math.PI / 2.2, rotRef.current.x)
      );
      drag.lastX = e.clientX;
      drag.lastY = e.clientY;
      drag.totalDist += Math.hypot(dx, dy);
      drawWheel();
    };

    const onMouseUp = () => {
      dragRef.current.dragging = false;
    };

    const onMouseLeave = () => {
      if (hoveredRef.current) {
        hoveredRef.current = null;
        drawWheel();
        updateTooltip(null);
      }
    };

    const onClick = (e: MouseEvent) => {
      if (dragRef.current.totalDist > 5) return;
      const { mx, my } = toLocal(e);
      const target = getClosestPoint(mx, my, 12);
      if (target) onSelect(target.color);
    };

    canvas.addEventListener("mousedown", onMouseDown);
    canvas.addEventListener("mouseleave", onMouseLeave);
    canvas.addEventListener("click", onClick);
    window.addEventListener("mousemove", onMouseMove);
    window.addEventListener("mouseup", onMouseUp);

    drawWheel();

    return () => {
      canvas.removeEventListener("mousedown", onMouseDown);
      canvas.removeEventListener("mouseleave", onMouseLeave);
      canvas.removeEventListener("click", onClick);
      window.removeEventListener("mousemove", onMouseMove);
      window.removeEventListener("mouseup", onMouseUp);
    };
  }, [points, filter, selected, onSelect]);

  return (
    <div className="color-wheel-wrapper">
      <canvas
        ref={canvasRef}
        width={SIZE}
        height={SIZE}
        className="color-wheel"
      />
      {FILTERS.map((f) => (
        <button
          key={f}
          type="button"
          className={`wheel-filter is-${f} ${filter === f ? "active" : ""}`}
          onClick={() => setFilter(f)}
        >
          {labels[f]}
        </button>
      ))}
      <div className="color-tooltip" ref={tooltipRef}>
        <div className="tooltip-swatch" />
        <div className="tooltip-id">-</div>
        <div className="tooltip-hex">-</div>
      </div>
    </div>
  );
}
