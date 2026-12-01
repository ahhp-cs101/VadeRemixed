/**
 * Encodes a cropped HTMLCanvasElement into a compact binary `image/webp` Blob
 * (quality 0.85) with a graceful fallback to `image/png` if the runtime lacks WebP encoding.
 * Reduces IndexedDB footprint by ~33-70% vs Base64 PNG strings inside StudyCard records.
 */
export async function canvasToWebpBlob(
  canvas: HTMLCanvasElement,
  quality: number = 0.85
): Promise<{ blob: Blob; mimeType: string }> {
  const tryEncode = (mime: string, q?: number): Promise<Blob | null> =>
    new Promise((resolve) => {
      if (typeof canvas.toBlob !== 'function') {
        resolve(null);
        return;
      }
      canvas.toBlob((blob) => resolve(blob), mime, q);
    });

  const webpBlob = await tryEncode('image/webp', quality);
  if (webpBlob && webpBlob.size > 0 && webpBlob.type === 'image/webp') {
    return { blob: webpBlob, mimeType: 'image/webp' };
  }

  const pngBlob = await tryEncode('image/png');
  if (pngBlob && pngBlob.size > 0) {
    return { blob: pngBlob, mimeType: pngBlob.type || 'image/png' };
  }

  // Last-resort synchronous fallback via data URL
  const dataUrl = canvas.toDataURL('image/png');
  const fallbackBlob = dataUrlToBlob(dataUrl);
  return { blob: fallbackBlob, mimeType: fallbackBlob.type || 'image/png' };
}

export function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      if (typeof reader.result === 'string') {
        resolve(reader.result);
      } else {
        reject(new Error('Failed to serialize image blob'));
      }
    };
    reader.onerror = () => reject(reader.error ?? new Error('FileReader error'));
    reader.readAsDataURL(blob);
  });
}

export function dataUrlToBlob(dataUrl: string): Blob {
  const [header, b64] = dataUrl.split(',');
  const mimeMatch = header?.match(/data:([^;]+);base64/i);
  const mimeType = mimeMatch?.[1] || 'image/webp';
  const binary = atob(b64 || '');
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Blob([bytes], { type: mimeType });
}
