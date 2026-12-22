// Image byte inspection, shared by the two routes that handle image payloads.
//
// r2.ts reads images *out* of the generated diagram HTML; scan.ts accepts one
// *in* from a phone camera. Both face the same problem from opposite ends — a
// declared content type that may not describe the bytes — so the signature
// check lives here rather than in either of them.

/**
 * Determines the real image type from the bytes.
 *
 * The declared type cannot be trusted: build_html.py writes `data:image/jpeg`
 * for every diagram regardless of the actual encoding, so the majority of
 * these "jpeg" payloads are in fact PNG. Browsers sniff and render them
 * anyway, which is why it went unnoticed, but serving PNG bytes as
 * image/jpeg is wrong and breaks anything that trusts the header.
 *
 * Falls back to the declared type only when no signature matches. Callers that
 * need "is this an image at all" must use isImageSignature() instead — this
 * function always returns something, by design.
 */
export function sniffContentType(bytes: Uint8Array, declared: string): string {
  const startsWith = (sig: number[], offset = 0) =>
    sig.every((b, i) => bytes[offset + i] === b);

  if (startsWith([0x89, 0x50, 0x4e, 0x47])) return 'image/png';
  if (startsWith([0xff, 0xd8, 0xff])) return 'image/jpeg';
  // RIFF....WEBP
  if (startsWith([0x52, 0x49, 0x46, 0x46]) && startsWith([0x57, 0x45, 0x42, 0x50], 8)) {
    return 'image/webp';
  }
  // ....ftypavif
  if (startsWith([0x66, 0x74, 0x79, 0x70, 0x61, 0x76, 0x69, 0x66], 4)) return 'image/avif';

  return `image/${declared === 'jpg' ? 'jpeg' : declared}`;
}

/**
 * Whether the bytes actually begin with a recognised image signature.
 *
 * Separate from sniffContentType because the two callers want opposite
 * behaviour on no-match. r2.ts is reading its own pipeline's output and should
 * fall back to the declared type; the scan route is reading an upload and must
 * reject it. Folding both into one function meant returning null and making
 * r2.ts handle a case that cannot happen to it.
 */
export function isImageSignature(bytes: Uint8Array): boolean {
  const startsWith = (sig: number[], offset = 0) =>
    sig.every((b, i) => bytes[offset + i] === b);

  return (
    startsWith([0x89, 0x50, 0x4e, 0x47]) ||
    startsWith([0xff, 0xd8, 0xff]) ||
    (startsWith([0x52, 0x49, 0x46, 0x46]) && startsWith([0x57, 0x45, 0x42, 0x50], 8)) ||
    startsWith([0x66, 0x74, 0x79, 0x70, 0x61, 0x76, 0x69, 0x66], 4)
  );
}

/**
 * Decoded byte length of a base64 payload, computed without decoding it.
 *
 * The size check has to happen before the decode, not after: decoding first to
 * measure would let an oversized body allocate its full size in the isolate
 * before being rejected, which is the thing the cap exists to prevent.
 */
export function base64ByteLength(base64: string): number {
  const padding = base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0;
  return Math.floor((base64.length * 3) / 4) - padding;
}
