// Rating-plate capture: decode the photo the camera handed us, shrink it, and
// hand the Worker a JPEG data URL.
//
// Capture is <input type="file" capture="environment"> — the system camera app,
// not getUserMedia. There is no live preview to align against, so the image the
// model gets is whatever the user framed.
import { notifyIfExpired } from './auth';

/**
 * Long edge of the uploaded image.
 *
 * A 12MP phone photo is ~4032px and ~3.5MB; at 1600px/q0.8 a plate photo lands
 * around 250-400KB, or ~350-550KB once base64 inflates it by 4/3. Groq bills a
 * flat token count per image regardless of dimensions, so the only thing more
 * pixels buy is upload time on the cell connection this feature runs over.
 */
const MAX_EDGE = 1600;
const JPEG_QUALITY = 0.8;

interface Decoded {
  source: CanvasImageSource;
  /** Dimensions *after* EXIF rotation, so these may be swapped vs. the file. */
  width: number;
  height: number;
  release(): void;
}

/**
 * Decodes the file with its EXIF orientation applied.
 *
 * An iPhone held upright shooting with the rear camera writes Orientation=6 and
 * stores the pixels sideways. Testing showed the vision model reads a 90°-
 * rotated plate correctly anyway, so this is a quality measure rather than a
 * correctness one — but it is nearly free, so it is done.
 *
 * `imageOrientation: 'from-image'` is passed explicitly rather than relied on
 * as a default, because browsers that don't know the value default to
 * *ignoring* EXIF. Passing it makes them fail loudly instead: Safari 15's
 * ImageBitmapOptions enum is the older `"none" | "flipY"`, so the unknown value
 * rejects with a TypeError, which is what routes us to the fallback.
 *
 * The fallback is deliberately NOT the same call without the option — that is
 * exactly the sideways image. It is an <img>, which has had
 * `image-orientation: from-image` as its initial value since Safari 13.1 /
 * Chrome 81, and whose oriented intrinsic size is what drawImage uses. That
 * path supports more browsers than createImageBitmap does, so nothing is lost.
 */
async function decodeOriented(file: File): Promise<Decoded> {
  try {
    const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
    return {
      source: bitmap,
      width: bitmap.width,
      height: bitmap.height,
      release: () => bitmap.close(),
    };
  } catch {
    // Two different reasons land here: an old enum (handled by the <img> path
    // below) and an undecodable file (handled by the decode() rejection).
  }

  const url = URL.createObjectURL(file);
  const img = new Image();
  img.src = url;
  try {
    await img.decode();
  } catch {
    URL.revokeObjectURL(url);
    throw new Error('That photo could not be opened. Try taking it again.');
  }

  return {
    source: img,
    width: img.naturalWidth,
    height: img.naturalHeight,
    release: () => URL.revokeObjectURL(url),
  };
}

/**
 * Shrinks a captured photo to a JPEG data URL, ready to POST.
 *
 * Re-encoding is unconditional, even for an image already under MAX_EDGE: it
 * normalises a PNG screenshot to JPEG (which is how this gets tested without an
 * appliance) and it drops the EXIF block, so the photo's GPS tag never leaves
 * the device. Nothing is stored server-side either.
 */
export async function downscaleForScan(file: File): Promise<string> {
  const decoded = await decodeOriented(file);
  try {
    const scale = Math.min(1, MAX_EDGE / Math.max(decoded.width, decoded.height));
    const width = Math.round(decoded.width * scale);
    const height = Math.round(decoded.height * scale);

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;

    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('This browser could not prepare the photo.');

    // Characters stamped on a plate are 10-20px tall in a 4032px photo. The
    // default 'low' smoothing box-filters them into mush on the way down.
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(decoded.source, 0, 0, width, height);

    return canvas.toDataURL('image/jpeg', JPEG_QUALITY);
  } finally {
    decoded.release();
  }
}

export interface PlateReading {
  /** Best reading first, then alternates. Empty when nothing was legible. */
  candidates: string[];
  brand: string | null;
  serial: string | null;
}

/** Posts a prepared image to the Worker and returns what it read. */
export async function scanPlate(image: string, signal: AbortSignal): Promise<PlateReading> {
  const res = await fetch('/api/scan', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ image }),
    signal,
  });

  if (!res.ok) {
    notifyIfExpired(res);
    const detail = await res.json().catch(() => null);
    throw new Error(detail?.error ?? `Scan failed (${res.status})`);
  }

  return res.json() as Promise<PlateReading>;
}
