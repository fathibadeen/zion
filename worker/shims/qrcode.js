/**
 * qrcode shim for the Sites worker: renders an SVG data URL instead of PNG.
 * Uses only the pure-JS QR encoder and SVG renderer (no canvas, no pngjs, no fs).
 */
import QRCodeCore from 'qrcode/lib/core/qrcode.js';
import svgTag from 'qrcode/lib/renderer/svg-tag.js';

const renderSvg = svgTag.render || (svgTag.default && svgTag.default.render) || svgTag;

export async function toDataURL(text, options = {}) {
  const qr = QRCodeCore.create(String(text), {
    errorCorrectionLevel: options.errorCorrectionLevel || 'M',
  });
  const svg = renderSvg(qr, {
    margin: options.margin == null ? 1 : options.margin,
    width: options.width || 220,
    color: options.color,
  });
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

export async function toString(text, options = {}) {
  const qr = QRCodeCore.create(String(text), {
    errorCorrectionLevel: options.errorCorrectionLevel || 'M',
  });
  return renderSvg(qr, {
    margin: options.margin == null ? 1 : options.margin,
    width: options.width || 220,
    color: options.color,
  });
}

export default { toDataURL, toString };
