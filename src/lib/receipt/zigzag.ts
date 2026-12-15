/** Points of a polygon whose bottom edge is a row of teeth, like a torn receipt. */
export function zigzagPoints(width: number, depth: number, tooth: number): string {
  const n = Math.round(width / tooth);
  const w = width / n;
  const pts = ["0,0", `${width},0`];
  for (let i = n; i >= 0; i--) pts.push(`${(i * w).toFixed(1)},${i % 2 === 0 ? depth : 0}`);
  return pts.join(" ");
}
