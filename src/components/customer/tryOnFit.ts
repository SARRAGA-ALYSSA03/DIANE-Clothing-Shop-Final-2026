/**
 * Garment fitting helpers for the DIANE live virtual try-on.
 *
 * Everything here is a 2D approximation: a transparent product PNG is placed
 * and gently mesh-warped onto MediaPipe pose landmarks. There is no cloth
 * simulation and no 3D body model.
 *
 * The helpers are kept free of React so they can be tested in isolation.
 */

export interface GarmentBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface GarmentProfile {
  /** Visible (non-transparent) area of the PNG, in image pixels. */
  bounds: GarmentBounds;
  /** bounds.height / bounds.width */
  aspect: number;
  /**
   * For each of PROFILE_ROWS rows of the visible area: the width of the
   * opaque run that crosses the garment's centre line, as a fraction of
   * bounds.width. Sleeves that hang separately from the body are excluded, so
   * this describes the garment's body. Null when the pixels cannot be read
   * (cross-origin image without CORS) or the PNG has an opaque background.
   */
  core: Float32Array | null;
  /** Normalised row (0–1 of bounds.height) of the garment's shoulder line. */
  shoulderRow: number;
  /** Normalised row where the garment body ends (below are only sleeve ends). */
  bodyEnd: number;
  /** Cropped and, if large, downscaled copy of the visible garment. */
  source: CanvasImageSource;
  /** Pixels in `source` per pixel of the original image. */
  sourceScale: number;
  /** Offset of `source` inside the original image, in original pixels. */
  sourceOffsetX: number;
  sourceOffsetY: number;
}

const PROFILE_ROWS = 48;
const ALPHA_THRESHOLD = 8;
const MAX_SOURCE_SIZE = 1024;

const profileCache = new WeakMap<HTMLImageElement, GarmentProfile>();

const clamp = (value: number, minimum: number, maximum: number) =>
  Math.max(minimum, Math.min(maximum, value));

function fallbackProfile(garment: HTMLImageElement): GarmentProfile {
  const width = garment.naturalWidth || 1;
  const height = garment.naturalHeight || 1;
  return {
    bounds: { x: 0, y: 0, width, height },
    aspect: height / width,
    core: null,
    shoulderRow: 0.06,
    bodyEnd: 1,
    source: garment,
    sourceScale: 1,
    sourceOffsetX: 0,
    sourceOffsetY: 0,
  };
}

/** Median of three, used to remove single-row noise from the width profile. */
function smoothProfile(values: Float32Array): Float32Array {
  const out = new Float32Array(values.length);
  for (let i = 0; i < values.length; i += 1) {
    const a = values[Math.max(0, i - 1)]!;
    const b = values[i]!;
    const c = values[Math.min(values.length - 1, i + 1)]!;
    out[i] = Math.max(Math.min(a, b), Math.min(Math.max(a, b), c));
  }
  return out;
}

/**
 * Measure a garment PNG once: its visible bounds, the width of its body row by
 * row, where its shoulder line is, and a cropped copy for fast drawing. The
 * supplied DIANE overlays use a 1414 x 2000 canvas with large transparent
 * margins and include sleeves, so fitting the whole canvas to the torso makes
 * the garment body far too small.
 */
export function getGarmentProfile(garment: HTMLImageElement): GarmentProfile {
  const cached = profileCache.get(garment);
  if (cached) return cached;

  const imageWidth = garment.naturalWidth;
  const imageHeight = garment.naturalHeight;
  if (!imageWidth || !imageHeight) return fallbackProfile(garment);

  const scanCanvas = document.createElement("canvas");
  scanCanvas.width = imageWidth;
  scanCanvas.height = imageHeight;
  const scanContext = scanCanvas.getContext("2d", { willReadFrequently: true });
  if (!scanContext) {
    const fallback = fallbackProfile(garment);
    profileCache.set(garment, fallback);
    return fallback;
  }

  let profile: GarmentProfile;
  try {
    scanContext.drawImage(garment, 0, 0);
    const pixels = scanContext.getImageData(0, 0, imageWidth, imageHeight).data;
    const alphaAt = (x: number, y: number) => pixels[(y * imageWidth + x) * 4 + 3]!;

    // A product photo with a white/solid background is not a cut-out.
    const opaqueBackground =
      [alphaAt(0, 0), alphaAt(imageWidth - 1, 0), alphaAt(0, imageHeight - 1), alphaAt(imageWidth - 1, imageHeight - 1)]
        .every((alpha) => alpha > 200);

    let minX = imageWidth;
    let minY = imageHeight;
    let maxX = -1;
    let maxY = -1;
    for (let y = 0; y < imageHeight; y += 1) {
      const rowStart = y * imageWidth;
      for (let x = 0; x < imageWidth; x += 1) {
        if (pixels[(rowStart + x) * 4 + 3]! > ALPHA_THRESHOLD) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }

    if (maxX < minX || maxY < minY) {
      profile = fallbackProfile(garment);
    } else {
      // Keep a small transparent safety margin so soft garment edges are not clipped.
      const paddingX = Math.round((maxX - minX + 1) * 0.02);
      const paddingY = Math.round((maxY - minY + 1) * 0.02);
      const left = Math.max(0, minX - paddingX);
      const top = Math.max(0, minY - paddingY);
      const right = Math.min(imageWidth, maxX + 1 + paddingX);
      const bottom = Math.min(imageHeight, maxY + 1 + paddingY);
      const bounds = { x: left, y: top, width: right - left, height: bottom - top };

      let core: Float32Array | null = null;
      let shoulderRow = 0.06;
      let bodyEnd = 1;

      if (!opaqueBackground) {
        const rawCore = new Float32Array(PROFILE_ROWS);
        const rawFull = new Float32Array(PROFILE_ROWS);
        const centerX = Math.round(bounds.x + bounds.width / 2);
        const searchRadius = Math.round(bounds.width * 0.15);
        for (let row = 0; row < PROFILE_ROWS; row += 1) {
          const y = Math.min(imageHeight - 1, Math.round(bounds.y + ((row + 0.5) / PROFILE_ROWS) * bounds.height));
          const opaque = (x: number) => alphaAt(x, y) > ALPHA_THRESHOLD;
          let first = -1;
          let last = -1;
          for (let x = bounds.x; x < bounds.x + bounds.width; x += 1) {
            if (opaque(x)) {
              if (first < 0) first = x;
              last = x;
            }
          }
          rawFull[row] = first < 0 ? 0 : (last - first + 1) / bounds.width;

          let seed = -1;
          for (let offset = 0; offset <= searchRadius; offset += 1) {
            if (opaque(centerX - offset)) { seed = centerX - offset; break; }
            if (opaque(centerX + offset)) { seed = centerX + offset; break; }
          }
          if (seed < 0) {
            rawCore[row] = 0;
            continue;
          }
          let runLeft = seed;
          let runRight = seed;
          while (runLeft > bounds.x && opaque(runLeft - 1)) runLeft -= 1;
          while (runRight < bounds.x + bounds.width - 1 && opaque(runRight + 1)) runRight += 1;
          rawCore[row] = (runRight - runLeft + 1) / bounds.width;
        }
        core = smoothProfile(rawCore);
        const full = smoothProfile(rawFull);

        // Shoulder line: first row in the upper part that reaches 70% of the
        // widest upper row (where the neckline/straps open out into shoulders).
        const upperRows = Math.round(PROFILE_ROWS * 0.45);
        let widestUpper = 0;
        for (let row = 0; row < upperRows; row += 1) widestUpper = Math.max(widestUpper, full[row]!);
        for (let row = 0; row < upperRows; row += 1) {
          if (full[row]! >= widestUpper * 0.7) {
            shoulderRow = Math.min(0.2, (row + 0.5) / PROFILE_ROWS);
            break;
          }
        }

        // Body end: below this only separate sleeve cuffs remain.
        let lastBodyRow = PROFILE_ROWS - 1;
        while (lastBodyRow > PROFILE_ROWS / 2 && core[lastBodyRow]! < 0.25) lastBodyRow -= 1;
        bodyEnd = (lastBodyRow + 1) / PROFILE_ROWS;
      }

      // Cropped, downscaled source: much cheaper to draw 100+ times per frame.
      const sourceScale = Math.min(1, MAX_SOURCE_SIZE / Math.max(bounds.width, bounds.height));
      const source = document.createElement("canvas");
      source.width = Math.max(1, Math.round(bounds.width * sourceScale));
      source.height = Math.max(1, Math.round(bounds.height * sourceScale));
      const sourceContext = source.getContext("2d");
      if (sourceContext) {
        sourceContext.imageSmoothingQuality = "high";
        sourceContext.drawImage(
          garment, bounds.x, bounds.y, bounds.width, bounds.height, 0, 0, source.width, source.height,
        );
      }

      profile = sourceContext
        ? {
          bounds,
          aspect: bounds.height / bounds.width,
          core,
          shoulderRow,
          bodyEnd,
          source,
          sourceScale,
          sourceOffsetX: bounds.x,
          sourceOffsetY: bounds.y,
        }
        : { ...fallbackProfile(garment), bounds, aspect: bounds.height / bounds.width, core, shoulderRow, bodyEnd };
    }
  } catch {
    // If the remote image does not permit pixel inspection, draw the whole
    // image rather than stopping the live try-on camera.
    profile = fallbackProfile(garment);
  } finally {
    scanCanvas.width = 0;
    scanCanvas.height = 0;
  }

  profileCache.set(garment, profile);
  return profile;
}

/** Body-width fraction at normalised garment row v (linear between rows). */
export function coreWidthAt(profile: GarmentProfile, v: number): number | null {
  if (!profile.core) return null;
  const position = clamp(v, 0, 1) * PROFILE_ROWS - 0.5;
  const index = clamp(Math.floor(position), 0, PROFILE_ROWS - 1);
  const next = Math.min(PROFILE_ROWS - 1, index + 1);
  const amount = clamp(position - index, 0, 1);
  return profile.core[index]! + (profile.core[next]! - profile.core[index]!) * amount;
}

/** Narrowest body row in a vertical window of the garment. */
function narrowestBodyRow(profile: GarmentProfile, from: number, to: number) {
  let best = { v: (from + to) / 2, width: Number.POSITIVE_INFINITY };
  if (!profile.core) return best;
  for (let row = 0; row < PROFILE_ROWS; row += 1) {
    const v = (row + 0.5) / PROFILE_ROWS;
    if (v < from || v > to) continue;
    const width = profile.core[row]!;
    if (width >= 0.15 && width < best.width) best = { v, width };
  }
  return best;
}

/**
 * Angle of the line between two landmarks, measured from the one further left
 * in the image to the one further right, clamped to a plausible lean.
 *
 * MediaPipe's "left" shoulder/hip is the person's left, which is on the right
 * of a front-camera image. Measuring left→right landmark order gives angles
 * near ±180° that flip sign when the person stands straight, which made the
 * overlay skew and flicker and turned skirts and pants upside down.
 */
export function imageTilt(ax: number, ay: number, bx: number, by: number): number {
  const [left, right] = ax <= bx ? [[ax, ay], [bx, by]] : [[bx, by], [ax, ay]];
  const angle = Math.atan2(right[1]! - left[1]!, Math.max(1, right[0]! - left[0]!));
  return clamp(angle, -0.4, 0.4);
}

/** Body measurements in canvas pixels, already smoothed by the caller. */
export interface BodyFrame {
  shoulderCenterX: number;
  shoulderY: number;
  hipCenterX: number;
  hipY: number;
  /** Distance between the two shoulder landmarks (joint centres). */
  jointSpan: number;
  torsoLength: number;
  /** Front-view body widths, from the segmentation silhouette when available. */
  waistWidth: number;
  hipWidth: number;
  shoulderTilt: number;
  hipTilt: number;
}

export type UpperGarmentKind = "top" | "outerwear" | "dress";
export type LowerGarmentKind = "pants" | "shorts" | "skirt";

export interface GarmentWarpFit {
  topY: number;
  height: number;
  /** Full garment width (sleeves included) at normalised garment rows. */
  anchors: Array<{ v: number; width: number }>;
  shoulderY: number;
  hipY: number;
  shoulderCenterX: number;
  hipCenterX: number;
  shoulderTilt: number;
  hipTilt: number;
}

/**
 * Size and place an upper-body garment.
 *
 * Width: the garment's own narrowest body row (its waist) is matched to the
 * wearer's waist plus a little ease, and the whole garment, sleeves
 * included, is scaled by the same factor so sleeves keep their shape instead
 * of being squeezed onto the shoulders.
 *
 * Position: the garment's shoulder line sits on the shoulder landmarks.
 *
 * Height: for tops and outerwear the body hem is aimed just below the hips;
 * for dresses the garment waist is aimed at the wearer's waist. Either way
 * the height stays within a limited band of the garment's natural proportions.
 */
export function computeUpperBodyFit(
  kind: UpperGarmentKind,
  profile: GarmentProfile,
  body: BodyFrame,
): GarmentWarpFit {
  const span = Math.max(1, body.jointSpan);
  const hasProfile = profile.core !== null;
  const ease = kind === "outerwear" ? 1.12 : 1.05;

  let fullWidth: number;
  let waistRow = kind === "dress" ? 0.3 : 0.55;
  if (hasProfile) {
    const window: [number, number] = kind === "dress"
      ? [0.12, 0.45]
      : [0.32, Math.max(0.4, Math.min(0.78, profile.bodyEnd - 0.05))];
    const narrowest = narrowestBodyRow(profile, window[0], window[1]);
    waistRow = narrowest.v;
    if (!Number.isFinite(narrowest.width)) {
      fullWidth = span * 1.45;
    } else if (narrowest.width > 0.72) {
      // Sleeves sewn/lying against the body (knits, bombers): the measured
      // run is body + both sleeves, so match it to waist + both arms.
      fullWidth = ((body.waistWidth + span * 0.64) * ease) / narrowest.width;
    } else {
      fullWidth = (body.waistWidth * ease) / Math.max(0.25, narrowest.width);
    }
  } else {
    fullWidth = span * (kind === "outerwear" ? 1.6 : 1.45);
  }
  fullWidth = clamp(
    fullWidth,
    span * (kind === "outerwear" ? 1.4 : 1.25),
    span * (kind === "dress" ? 2.8 : 2.3),
  );

  const naturalHeight = fullWidth * profile.aspect;
  // The top of the shoulder sits a little above the shoulder joint landmark.
  const shoulderLift = span * 0.1;
  const shoulderRow = profile.shoulderRow;
  let height: number;
  if (kind === "dress") {
    const personWaistY = body.shoulderY + body.torsoLength * 0.58;
    const desired = (personWaistY - body.shoulderY + shoulderLift) / Math.max(0.08, waistRow - shoulderRow);
    height = clamp(desired, naturalHeight * 0.85, naturalHeight * 1.15);
  } else {
    const hemY = body.hipY + body.torsoLength * (kind === "outerwear" ? 0.14 : 0.04);
    const desired = (hemY - body.shoulderY + shoulderLift) / Math.max(0.3, profile.bodyEnd - shoulderRow);
    height = clamp(desired, naturalHeight * 0.74, naturalHeight * 1.1);
  }
  const topY = body.shoulderY - shoulderLift - shoulderRow * height;

  const anchors = [{ v: 0, width: fullWidth }];
  if (kind !== "dress" && hasProfile) {
    // Let the hem follow the hips a little, without changing the design much.
    const hemRow = Math.max(waistRow + 0.1, profile.bodyEnd - 0.04);
    const hemCore = coreWidthAt(profile, hemRow);
    const hemRatio = hemCore && hemCore >= 0.3
      ? clamp((body.hipWidth * ease) / (hemCore * fullWidth), 0.94, 1.12)
      : 1;
    anchors.push({ v: waistRow, width: fullWidth }, { v: 1, width: fullWidth * hemRatio });
  } else {
    anchors.push({ v: 1, width: fullWidth });
  }

  return {
    topY,
    height,
    anchors,
    shoulderY: body.shoulderY,
    hipY: body.hipY,
    shoulderCenterX: body.shoulderCenterX,
    hipCenterX: body.hipCenterX,
    shoulderTilt: body.shoulderTilt,
    hipTilt: body.hipTilt,
  };
}

export interface GarmentRectFit {
  /** Waistband centre. */
  centerX: number;
  topY: number;
  width: number;
  height: number;
  tilt: number;
}

/**
 * Size and place a bottom: the waistband (top rows of the PNG) is matched to
 * the wearer's high-hip width, and the garment keeps its own length, except
 * that pants may stretch or shrink a little to reach visible ankles.
 */
export function computeLowerBodyFit(
  kind: LowerGarmentKind,
  profile: GarmentProfile,
  body: BodyFrame,
  ankleY: number | null,
): GarmentRectFit {
  const waistband = coreWidthAt(profile, 0.03) ?? 0.85;
  let width = (body.hipWidth * 0.98) / Math.max(0.3, waistband);
  width = clamp(width, body.hipWidth * 0.9, body.hipWidth * 2.4);
  const naturalHeight = width * profile.aspect;
  const topY = body.hipY - body.torsoLength * 0.2;
  const height = kind === "pants" && ankleY !== null
    ? clamp(ankleY + body.torsoLength * 0.04 - topY, naturalHeight * 0.85, naturalHeight * 1.15)
    : naturalHeight;
  return { centerX: body.hipCenterX, topY, width, height, tilt: body.hipTilt };
}

/** Draw a bottom rotated about its waistband centre. */
export function drawGarmentRect(context: CanvasRenderingContext2D, profile: GarmentProfile, fit: GarmentRectFit) {
  const { source, sourceScale, bounds, sourceOffsetX, sourceOffsetY } = profile;
  context.save();
  context.translate(fit.centerX, fit.topY);
  context.rotate(fit.tilt);
  context.drawImage(
    source,
    (bounds.x - sourceOffsetX) * sourceScale,
    (bounds.y - sourceOffsetY) * sourceScale,
    bounds.width * sourceScale,
    bounds.height * sourceScale,
    -fit.width / 2,
    0,
    fit.width,
    fit.height,
  );
  context.restore();
}

type Point = { x: number; y: number };

function drawImageTriangle(
  context: CanvasRenderingContext2D,
  image: CanvasImageSource,
  source: [Point, Point, Point],
  destination: [Point, Point, Point],
) {
  const [s0, s1, s2] = source;
  const [d0, d1, d2] = destination;
  const ux = s1.x - s0.x;
  const uy = s1.y - s0.y;
  const vx = s2.x - s0.x;
  const vy = s2.y - s0.y;
  const determinant = ux * vy - vx * uy;
  if (Math.abs(determinant) < 0.001) return;

  const dux = d1.x - d0.x;
  const duy = d1.y - d0.y;
  const dvx = d2.x - d0.x;
  const dvy = d2.y - d0.y;
  const a = (dux * vy - dvx * uy) / determinant;
  const c = (dvx * ux - dux * vx) / determinant;
  const b = (duy * vy - dvy * uy) / determinant;
  const d = (dvy * ux - duy * vx) / determinant;
  const e = d0.x - a * s0.x - c * s0.y;
  const f = d0.y - b * s0.x - d * s0.y;

  // Grow the clip triangle slightly so neighbouring triangles overlap; an
  // exact clip leaves faint anti-aliased seams across the garment.
  const centroidX = (d0.x + d1.x + d2.x) / 3;
  const centroidY = (d0.y + d1.y + d2.y) / 3;
  const grow = (point: Point) => {
    const dx = point.x - centroidX;
    const dy = point.y - centroidY;
    const length = Math.hypot(dx, dy) || 1;
    return { x: point.x + (dx / length) * 0.9, y: point.y + (dy / length) * 0.9 };
  };
  const g0 = grow(d0);
  const g1 = grow(d1);
  const g2 = grow(d2);

  context.save();
  context.beginPath();
  context.moveTo(g0.x, g0.y);
  context.lineTo(g1.x, g1.y);
  context.lineTo(g2.x, g2.y);
  context.closePath();
  context.clip();
  context.transform(a, b, c, d, e, f);
  context.drawImage(image, 0, 0);
  context.restore();
}

/**
 * Mesh-warp the garment cutout so it follows the shoulder-to-hip centre line
 * and lean of the body. Rows below the hips keep the hip centre and lean.
 */
export function drawGarmentWarp(context: CanvasRenderingContext2D, profile: GarmentProfile, fit: GarmentWarpFit) {
  const { source, sourceScale, bounds, sourceOffsetX, sourceOffsetY } = profile;
  const columns = 6;
  const rows = 10;
  const anchors = fit.anchors;
  const torsoSpan = Math.max(1, fit.hipY - fit.shoulderY);

  const widthAt = (v: number) => {
    const next = anchors.findIndex((anchor) => anchor.v >= v);
    if (next <= 0) return anchors[0]!.width;
    const end = anchors[next]!;
    const start = anchors[next - 1]!;
    const amount = end.v === start.v ? 0 : (v - start.v) / (end.v - start.v);
    return start.width + (end.width - start.width) * amount;
  };
  const pointAt = (u: number, v: number): Point => {
    const width = widthAt(v);
    const rowY = fit.topY + v * fit.height;
    const along = clamp((rowY - fit.shoulderY) / torsoSpan, 0, 1);
    const centerX = fit.shoulderCenterX + (fit.hipCenterX - fit.shoulderCenterX) * along;
    const tilt = fit.shoulderTilt + (fit.hipTilt - fit.shoulderTilt) * along;
    const offset = (u - 0.5) * width;
    return { x: centerX + offset * Math.cos(tilt), y: rowY + offset * Math.sin(tilt) };
  };
  const sourcePoint = (u: number, v: number): Point => ({
    x: (bounds.x - sourceOffsetX + u * bounds.width) * sourceScale,
    y: (bounds.y - sourceOffsetY + v * bounds.height) * sourceScale,
  });

  for (let row = 0; row < rows; row += 1) {
    for (let column = 0; column < columns; column += 1) {
      const u0 = column / columns;
      const u1 = (column + 1) / columns;
      const v0 = row / rows;
      const v1 = (row + 1) / rows;
      const sTopLeft = sourcePoint(u0, v0);
      const sTopRight = sourcePoint(u1, v0);
      const sBottomLeft = sourcePoint(u0, v1);
      const sBottomRight = sourcePoint(u1, v1);
      const dTopLeft = pointAt(u0, v0);
      const dTopRight = pointAt(u1, v0);
      const dBottomLeft = pointAt(u0, v1);
      const dBottomRight = pointAt(u1, v1);
      drawImageTriangle(context, source, [sTopLeft, sTopRight, sBottomRight], [dTopLeft, dTopRight, dBottomRight]);
      drawImageTriangle(context, source, [sTopLeft, sBottomRight, sBottomLeft], [dTopLeft, dBottomRight, dBottomLeft]);
    }
  }
}

/**
 * Estimate the visible body silhouette width at a normalized vertical position.
 * This is a relative pixel estimate, not a centimeter measurement. We measure
 * the connected foreground around the torso center to avoid including the room.
 */
export function getSilhouetteWidthAtY(
  maskCanvas: HTMLCanvasElement | null,
  normalizedY: number,
  normalizedCenterX: number,
): number | null {
  if (!maskCanvas || !maskCanvas.width || !maskCanvas.height) return null;

  const y = Math.max(0, Math.min(maskCanvas.height - 1, Math.round(normalizedY * (maskCanvas.height - 1))));
  const centerX = Math.max(0, Math.min(maskCanvas.width - 1, Math.round(normalizedCenterX * (maskCanvas.width - 1))));
  const context = maskCanvas.getContext("2d", { willReadFrequently: true });
  if (!context) return null;

  try {
    const row = context.getImageData(0, y, maskCanvas.width, 1).data;
    const isPerson = (x: number) => row[x * 4 + 3]! > 72;
    const searchRadius = Math.max(8, Math.round(maskCanvas.width * 0.18));
    let seed = -1;
    for (let offset = 0; offset <= searchRadius; offset += 1) {
      const left = centerX - offset;
      const right = centerX + offset;
      if (left >= 0 && isPerson(left)) { seed = left; break; }
      if (right < maskCanvas.width && isPerson(right)) { seed = right; break; }
    }
    if (seed < 0) return null;

    let left = seed;
    let right = seed;
    while (left > 0 && isPerson(left - 1)) left -= 1;
    while (right < maskCanvas.width - 1 && isPerson(right + 1)) right += 1;
    const widthFraction = (right - left + 1) / maskCanvas.width;
    return widthFraction > 0.025 && widthFraction < 0.9 ? widthFraction : null;
  } catch {
    return null;
  }
}