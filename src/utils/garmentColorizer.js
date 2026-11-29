/**
 * Client-side garment colorway & hue shifter.
 * Operates strictly on the offscreen garment texture (preserving fabric folds,
 * shadows, highlights, and exact alpha transparency) without touching the live
 * webcam feed or skin tone.
 */

export const GARMENT_COLORWAYS = [
  { id: 'original', label: 'Original', swatch: null, rgb: null },
  { id: 'charcoal', label: 'Charcoal', swatch: '#2B2D30', rgb: [45, 47, 51] },
  { id: 'off-white', label: 'Off-White', swatch: '#ECE7DC', rgb: [236, 231, 220] },
  { id: 'forest-green', label: 'Forest Green', swatch: '#234232', rgb: [38, 72, 54] },
  { id: 'terracotta', label: 'Terracotta', swatch: '#B8563A', rgb: [184, 86, 58] },
  { id: 'navy', label: 'Navy', swatch: '#1D2E4A', rgb: [31, 49, 79] },
];

const clamp255 = (v) => (v < 0 ? 0 : v > 255 ? 255 : Math.round(v));

function rgbToHsl(r, g, b) {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  let h = 0;
  let s = 0;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    switch (max) {
      case rn:
        h = (gn - bn) / d + (gn < bn ? 6 : 0);
        break;
      case gn:
        h = (bn - rn) / d + 2;
        break;
      default:
        h = (rn - gn) / d + 4;
        break;
    }
    h /= 6;
  }
  return [h, s, l];
}

function hslToRgb(h, s, l) {
  const hue = ((h % 1) + 1) % 1;
  if (s === 0) {
    const v = clamp255(l * 255);
    return [v, v, v];
  }
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const hue2rgb = (t) => {
    let tt = t;
    if (tt < 0) tt += 1;
    if (tt > 1) tt -= 1;
    if (tt < 1 / 6) return p + (q - p) * 6 * tt;
    if (tt < 1 / 2) return q;
    if (tt < 2 / 3) return p + (q - p) * (2 / 3 - tt) * 6;
    return p;
  };
  return [
    clamp255(hue2rgb(hue + 1 / 3) * 255),
    clamp255(hue2rgb(hue) * 255),
    clamp255(hue2rgb(hue - 1 / 3) * 255),
  ];
}

function rotateRgbHue(rgb, hueDeg) {
  if (!hueDeg) return rgb;
  const [h, s, l] = rgbToHsl(rgb[0], rgb[1], rgb[2]);
  // Give near-neutral presets (Charcoal / Off-White) a subtle saturation boost if user shifts hue
  const effectiveSat = s < 0.14 ? 0.36 : s;
  return hslToRgb(h + hueDeg / 360, effectiveSat, l);
}

/**
 * Returns the active colorway metadata for UI pills & Look Card export.
 */
export function getColorwayMeta(colorwayId, customHue = 0) {
  const preset =
    GARMENT_COLORWAYS.find((c) => c.id === colorwayId) || GARMENT_COLORWAYS[0];
  const hue = Math.round(customHue || 0);

  if (preset.id === 'original' && hue === 0) {
    return { label: 'Original', swatch: null, isModified: false };
  }
  if (preset.id === 'original' && hue !== 0) {
    const [r, g, b] = hslToRgb(((hue / 360) % 1 + 1) % 1, 0.58, 0.52);
    const hex = `#${[r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('')}`;
    return {
      label: `Custom Hue (${hue > 0 ? `+${hue}°` : `${hue}°`})`,
      swatch: hex,
      isModified: true,
    };
  }
  if (hue !== 0 && preset.rgb) {
    const [r, g, b] = rotateRgbHue(preset.rgb, hue);
    const hex = `#${[r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('')}`;
    return {
      label: `${preset.label} (${hue > 0 ? `+${hue}°` : `${hue}°`})`,
      swatch: hex,
      isModified: true,
    };
  }
  return {
    label: preset.label,
    swatch: preset.swatch,
    isModified: true,
  };
}

/**
 * Produces a color-shifted offscreen canvas from a source garment HTMLImageElement.
 * Preserves fabric shadows, wrinkles, highlights, and exact alpha channel.
 */
export function applyGarmentColorway(sourceImg, colorwayId = 'original', customHue = 0) {
  if (!sourceImg) return null;
  const hue = Math.round(customHue || 0);
  if (colorwayId === 'original' && hue === 0) {
    return sourceImg;
  }

  const w = sourceImg.naturalWidth || sourceImg.width;
  const h = sourceImg.naturalHeight || sourceImg.height;
  if (!w || !h) return sourceImg;

  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(sourceImg, 0, 0, w, h);

  const imgData = ctx.getImageData(0, 0, w, h);
  const data = imgData.data;

  const preset = GARMENT_COLORWAYS.find((c) => c.id === colorwayId);
  const targetRgb = preset?.rgb ? rotateRgbHue(preset.rgb, hue) : null;

  if (targetRgb) {
    // 1. Measure mean opaque luminance so dark & light source tees both map naturally
    let lumSum = 0;
    let count = 0;
    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3] > 24) {
        lumSum += (0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2]) / 255;
        count++;
      }
    }
    const avgLum = count > 0 ? Math.max(0.14, lumSum / count) : 0.5;
    const targetLum =
      (0.299 * targetRgb[0] + 0.587 * targetRgb[1] + 0.114 * targetRgb[2]) / 255;
    // Soften contrast slightly when lifting a very dark tee to a light colorway (e.g. Off-White)
    const contrast = avgLum < 0.28 && targetLum > 0.65 ? 0.62 : 0.88;

    const [tR, tG, tB] = targetRgb;

    for (let i = 0; i < data.length; i += 4) {
      const a = data[i + 3];
      if (a === 0) continue;

      const r = data[i];
      const g = data[i + 1];
      const b = data[i + 2];
      const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;

      // Preserve relative fabric folds, wrinkles & highlights around base luminance
      const rel = lum / avgLum;
      const shade = Math.max(0.28, Math.min(1.32, 1 + (rel - 1) * contrast));

      // Keep crisp high-contrast graphic prints slightly readable by preserving a small luminance lift
      data[i] = clamp255(tR * shade);
      data[i + 1] = clamp255(tG * shade);
      data[i + 2] = clamp255(tB * shade);
      // Alpha data[i + 3] is untouched
    }
  } else {
    // Custom Hue rotation on Original colorway
    const hueShift = hue / 360;
    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3] === 0) continue;
      const [ph, ps, pl] = rgbToHsl(data[i], data[i + 1], data[i + 2]);
      // If the original garment is neutral (white/black/grey), inject subtle tint so hue slider responds visibly
      const outS = ps < 0.12 ? 0.28 : Math.min(0.95, ps);
      const [nr, ng, nb] = hslToRgb(ph + hueShift, outS, pl);
      data[i] = nr;
      data[i + 1] = ng;
      data[i + 2] = nb;
    }
  }

  ctx.putImageData(imgData, 0, 0);
  return canvas;
}
