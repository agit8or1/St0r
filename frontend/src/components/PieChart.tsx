import { CSSProperties, useState } from 'react';
import { slicePath } from '../utils/pieGeometry';

export interface PieSlice {
  name: string;
  value: number;
  color: string;
}

interface PieChartProps {
  data: PieSlice[];
  size: number;
  outerRadius: number;
  innerRadius?: number;
  /** Gap between slices, in degrees (only drawn when there is more than one slice). */
  paddingAngle?: number;
  /** Outline drawn around each slice; none by default. */
  stroke?: string;
  formatValue?: (value: number) => string;
  tooltipStyle?: CSSProperties;
  label?: string;
}

/**
 * A small pie or donut chart in plain SVG with a hover tooltip. The dashboard's two pies were the only
 * charts in St0r; drawing them here keeps a charting library (about a quarter of the old bundle) out of
 * the build.
 */
export function PieChart({
  data, size, outerRadius, innerRadius = 0, paddingAngle = 0, stroke = 'none', formatValue = String, tooltipStyle, label,
}: PieChartProps) {
  const [hover, setHover] = useState<{ slice: PieSlice; x: number; y: number } | null>(null);
  const slices = data.filter((d) => d.value > 0);
  const total = slices.reduce((a, d) => a + d.value, 0);
  const c = size / 2;
  const pad = slices.length > 1 ? paddingAngle : 0;
  const free = 360 - pad * slices.length;

  let angle = 0;
  const paths = slices.map((slice) => {
    const sweep = total ? (slice.value / total) * free : 0;
    const d = slicePath(c, outerRadius, innerRadius, angle, angle + sweep);
    angle += sweep + pad;
    return { slice, d };
  });

  return (
    <div className="relative shrink-0" style={{ width: size, height: size }} onMouseLeave={() => setHover(null)}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} role="img" aria-label={label} data-testid="pie-chart">
        {paths.map(({ slice, d }) => (
          <path
            key={slice.name}
            d={d}
            fill={slice.color}
            stroke={stroke}
            fillRule="evenodd"
            aria-label={`${slice.name}: ${formatValue(slice.value)}`}
            onMouseMove={(e) => {
              const box = e.currentTarget.ownerSVGElement?.getBoundingClientRect();
              setHover({ slice, x: e.clientX - (box?.left ?? 0), y: e.clientY - (box?.top ?? 0) });
            }}
          />
        ))}
      </svg>
      {hover && (
        <div
          className="pointer-events-none absolute z-10 whitespace-nowrap rounded-sm border border-gray-200 bg-white px-2 py-1 text-xs text-gray-900 shadow-sm"
          style={{ left: hover.x + 10, top: hover.y + 10, ...tooltipStyle }}
        >
          {hover.slice.name} : {formatValue(hover.slice.value)}
        </div>
      )}
    </div>
  );
}
