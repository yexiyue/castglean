import { useEffect, useState } from "react";
import { platforms, type Platform } from "../downloads";

type Device = { os?: Platform; recommended?: Platform };
type Hints = {
  platform: string;
  mobile: boolean;
  getHighEntropyValues?: (keys: string[]) => Promise<{ architecture?: string; bitness?: string }>;
};

async function detectDevice(): Promise<Device> {
  const hints = (navigator as Navigator & { userAgentData?: Hints }).userAgentData;
  const ua = navigator.userAgent;
  if (hints?.mobile || /Android|CrOS|iPhone|iPad|iPod|Mobile|Windows Phone/i.test(ua)) return {};
  const platform = hints?.platform || ua;
  const mac = /Macintosh|macOS|Mac OS X/i.test(platform);
  const windows = /Windows/i.test(platform);
  const linux = /Linux/i.test(platform) && platforms.includes("linux");
  // iPadOS can present itself as a desktop Mac.
  if ((!mac && !windows && !linux) || (mac && navigator.maxTouchPoints > 1)) return {};
  const os = mac ? "mac" : windows ? "win" : "linux";

  if (hints?.getHighEntropyValues) {
    try {
      const { architecture, bitness } = await hints.getHighEntropyValues([
        "architecture",
        "bitness",
      ]);
      if (architecture) {
        if (mac && architecture === "arm" && bitness === "64") return { os, recommended: "mac" };
        if ((windows || linux) && architecture === "x86" && bitness === "64")
          return { os, recommended: os };
        return {};
      }
    } catch {
      // Keep the system first, but never guess a withheld architecture.
    }
    return { os };
  }

  // Modern Apple silicon browsers also report "Intel Mac OS X". Never infer a chip from it.
  const arm = /\b(arm64|aarch64)\b/i.test(ua);
  if (mac && arm) return { os, recommended: "mac" };
  if (linux && !arm && /\b(x86_64|amd64)\b/i.test(ua)) return { os, recommended: os };
  if (windows && !arm && /\b(x64|x86_64|amd64|WOW64)\b/i.test(ua)) return { os, recommended: os };
  return { os };
}

// Astro hydrates the header, hero and closing action independently. Ask only once per page.
let detection: Promise<Device> | undefined;

export function useDownloadDevice() {
  const [device, setDevice] = useState<Device>();
  useEffect(() => {
    detection ??= detectDevice();
    void detection.then(setDevice);
  }, []);
  return device;
}
