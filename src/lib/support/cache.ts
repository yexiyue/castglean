import { commands } from "@/lib/bindings";
import { base64Blob, prepareImages } from "./images";
import type { SupportSession } from "./session";

async function digest(...parts: (string | number)[]) {
  const bytes = new TextEncoder().encode(JSON.stringify(parts));
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(hash), (n) =>
    n.toString(16).padStart(2, "0"),
  ).join("");
}

function encode(file: File) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",")[1]);
    reader.onerror = reader.onabort = () =>
      reject(new Error("Image unavailable"));
    reader.readAsDataURL(file);
  });
}

export function supportImageCache(project: string, session: SupportSession) {
  const scope = () => digest(project, session.widget, session.contact);

  return {
    async generation() {
      try {
        return await commands.supportCacheGeneration();
      } catch {
        return null;
      }
    },
    async save(
      ticket: string,
      message: string,
      images: File[],
      generation: number,
    ) {
      // Serialize conversions so only one base64 copy is in flight per send.
      for (const [index, image] of images.entries()) {
        try {
          await commands.saveSupportImage(
            await scope(),
            await digest(ticket, message, index),
            generation,
            await encode(image),
          );
        } catch {
          // The message has already been delivered. Never retry it for a cache failure.
        }
      }
    },
    async load(ticket: string, message: string, index: number) {
      try {
        const encoded = await commands.loadSupportImage(
          await scope(),
          await digest(ticket, message, index),
        );
        if (encoded) return (await prepareImages([base64Blob(encoded)], 0))[0];
      } catch {
        // The server's transcript still includes the attachment name.
      }
      return null;
    },
    async clear() {
      return commands.clearSupportSession(await scope());
    },
  };
}
