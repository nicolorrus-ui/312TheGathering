// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Hexproof contributors

type Point = { x: number; y: number };
export type CardPose = { centerX: number; centerY: number; width: number; height: number;
  angle: number; scale: number; tiltX: number; tiltY: number };
export type Grip = Point & CardPose & { plane: DOMMatrix };

// Read four projected border-box corners together, once per press. The visible
// quadrilateral includes ancestor transforms, transform origins and perspective.
// getBoundingClientRect alone loses that information, and getBoxQuads is not
// implemented in every supported browser.
function corners(button: HTMLElement, width: number, height: number, style: CSSStyleDeclaration) {
  const borderX = parseFloat(style.borderLeftWidth), borderY = parseFloat(style.borderTopWidth);
  const markers = [[0, 0], [width, 0], [width, height], [0, height]].map(([x, y]) => {
    const mark = document.createElement("i");
    mark.style.cssText = "position:absolute;width:0;height:0;pointer-events:none";
    mark.style.left = (x - borderX) + "px";
    mark.style.top = (y - borderY) + "px";
    return mark;
  });
  button.append(...markers);
  const points = markers.map((mark) => mark.getBoundingClientRect());
  for (const mark of markers) mark.remove();
  return points;
}

export function cardViewportMatrix(button: HTMLElement): DOMMatrix | undefined {
  const style = getComputedStyle(button), width = parseFloat(style.width), height = parseFloat(style.height);
  if (!(width > 0 && height > 0)) return;
  const [a, b, c, d] = corners(button, width, height, style);
  const bx = b.x - c.x, by = b.y - c.y, dx = d.x - c.x, dy = d.y - c.y;
  const qx = a.x - b.x + c.x - d.x, qy = a.y - b.y + c.y - d.y;
  const det = bx * dy - dx * by;
  if (Math.abs(det) < 1e-5) return;
  const g = (qx * dy - dx * qy) / det, h = (bx * qy - qx * by) / det;
  // Homography from a unit square to this exact screen-space quadrilateral.
  const ax = b.x - a.x + g * b.x, ay = b.y - a.y + g * b.y;
  const cx = d.x - a.x + h * d.x, cy = d.y - a.y + h * d.y;
  const matrix = new DOMMatrix();
  matrix.m11 = ax / width; matrix.m12 = ay / width; matrix.m14 = g / width;
  matrix.m21 = cx / height; matrix.m22 = cy / height; matrix.m24 = h / height;
  matrix.m41 = a.x; matrix.m42 = a.y;
  return matrix;
}

export function measureGrip(button: HTMLElement, pointer: Point): Grip | undefined {
  const matrix = cardViewportMatrix(button);
  if (!matrix) return;
  const style = getComputedStyle(button), width = parseFloat(style.width), height = parseFloat(style.height);
  const ux = matrix.m11 - pointer.x * matrix.m14, uy = matrix.m12 - pointer.y * matrix.m14;
  const vx = matrix.m21 - pointer.x * matrix.m24, vy = matrix.m22 - pointer.y * matrix.m24;
  const determinant = ux * vy - uy * vx;
  if (Math.abs(determinant) < 1e-5) return;
  const p = pointer.x - matrix.m41, q = pointer.y - matrix.m42;
  const x = (p * vy - q * vx) / determinant, y = (ux * q - uy * p) / determinant;
  const z = 1 + matrix.m14 * x + matrix.m24 * y;
  // Rebase the source's projective transform around the material point grabbed.
  // This is also the exact initial ghost pose, even mid-hover or mid-entry.
  const plane = new DOMMatrix();
  plane.m11 = ux / z; plane.m12 = uy / z; plane.m14 = matrix.m14 / z;
  plane.m21 = vx / z; plane.m22 = vy / z; plane.m24 = matrix.m24 / z;
  const center = matrix.transformPoint({ x: width / 2, y: height / 2 });
  return { x, y, width, height, centerX: center.x / center.w, centerY: center.y / center.w,
    angle: Math.atan2(plane.m12, plane.m11), scale: Math.hypot(plane.m11, plane.m12), tiltX: 0, tiltY: 0, plane };
}
