export const maxImages = 5;
export const maxImageBytes = 10 * 1024 * 1024;
export const imageTypes =
  "image/png,image/jpeg,image/webp,image/gif,image/avif,image/bmp";

export class UploadError extends Error {}

export function base64Blob(encoded: string) {
  const raw = atob(encoded);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  return new Blob([bytes]);
}

async function format(blob: Blob) {
  const head = new Uint8Array(await blob.slice(0, 12).arrayBuffer());
  const tag = String.fromCharCode(...head);
  if (tag.startsWith("\x89PNG\r\n\x1a\n")) return "png";
  if (tag.startsWith("\xff\xd8\xff")) return "jpeg";
  if (/^GIF8[79]a/.test(tag)) return "gif";
  if (tag.startsWith("BM")) return "bmp";
  if (/^ftypavi[fs]/.test(tag.slice(4))) return "avif";
  if (tag.startsWith("RIFF") && tag.slice(8) === "WEBP") return "webp";
  throw new Error("format");
}

// Use the detected type and a neutral name, never the user's path or filename.
export async function prepareImages(blobs: Blob[], offset: number) {
  if (!blobs.length || blobs.length + offset > maxImages)
    throw new Error("count");
  const images: File[] = [];
  for (const blob of blobs) {
    if (!blob.size || blob.size > maxImageBytes) throw new Error("size");
    const ext = await format(blob);
    const file = new File([blob], `image-${crypto.randomUUID()}.${ext}`, {
      type: `image/${ext}`,
    });
    const img = new Image();
    img.src = URL.createObjectURL(file);
    try {
      await img.decode();
    } finally {
      URL.revokeObjectURL(img.src);
    }
    images.push(file);
  }
  return images;
}

// Keep the server's attachment positions even if an entry has no usable metadata.
export function customerImageSlots(attachments: unknown): number[] {
  if (!Array.isArray(attachments)) return [];
  return attachments
    .slice(0, maxImages)
    .flatMap((file, index) =>
      typeof file?.content_type === "string" &&
      file.content_type.startsWith("image/")
        ? [index]
        : [],
    );
}

// Only inline images from the configured Support region. Never render HTML,
// follow arbitrary links, or transmit the current project URL.
const media =
  /^https:\/\/us-media\.posthog\.com\/uploaded_media\/[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\/?$/i;

export function replyPictures(rich: unknown, attachments: unknown) {
  const pictures = new Set<string>();
  const missing = new Set<string>();
  function add(src: unknown, name: unknown) {
    if (pictures.size + missing.size >= maxImages) return;
    if (typeof src === "string" && media.test(src)) pictures.add(src);
    else missing.add(typeof name === "string" ? name.slice(0, 128) : "");
  }
  function visit(value: unknown, depth: number) {
    if (depth > 8 || !value || typeof value !== "object") return;
    const node = value as Record<string, unknown>;
    if (node.type === "image") {
      const attrs = node.attrs as Record<string, unknown> | undefined;
      add(attrs?.src, attrs?.alt);
    } else if (Array.isArray(node.content)) {
      for (const child of node.content) visit(child, depth + 1);
    }
  }
  visit(rich, 0);
  if (Array.isArray(attachments)) {
    for (const file of attachments) {
      if (
        typeof file?.content_type === "string" &&
        file.content_type.startsWith("image/")
      )
        add(file.url, file.name);
    }
  }
  return { pictures: [...pictures], unavailable: [...missing] };
}
