// Geometry for components/PieChart.tsx.

const point = (r: number, deg: number, c: number) => {
  // Angles run counter-clockwise from 3 o'clock, as they did in the charting library this replaces.
  const rad = (-deg * Math.PI) / 180;
  return [c + r * Math.cos(rad), c + r * Math.sin(rad)];
};

/** SVG path for one slice (or ring segment when innerRadius > 0) between two angles in degrees. */
export function slicePath(c: number, outer: number, inner: number, start: number, end: number): string {
  const sweep = end - start;
  if (sweep >= 359.999) {
    // A full circle cannot be one arc: draw two half arcs (and the hole, for a ring).
    const ring = `M ${c - outer} ${c} A ${outer} ${outer} 0 1 0 ${c + outer} ${c} A ${outer} ${outer} 0 1 0 ${c - outer} ${c} Z`;
    return inner > 0
      ? `${ring} M ${c - inner} ${c} A ${inner} ${inner} 0 1 1 ${c + inner} ${c} A ${inner} ${inner} 0 1 1 ${c - inner} ${c} Z`
      : ring;
  }
  const large = sweep > 180 ? 1 : 0;
  const [x0, y0] = point(outer, start, c);
  const [x1, y1] = point(outer, end, c);
  if (inner <= 0) return `M ${c} ${c} L ${x0} ${y0} A ${outer} ${outer} 0 ${large} 0 ${x1} ${y1} Z`;
  const [x2, y2] = point(inner, end, c);
  const [x3, y3] = point(inner, start, c);
  return `M ${x0} ${y0} A ${outer} ${outer} 0 ${large} 0 ${x1} ${y1} L ${x2} ${y2} A ${inner} ${inner} 0 ${large} 1 ${x3} ${y3} Z`;
}
