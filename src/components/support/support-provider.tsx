import {
  createContext,
  type ReactNode,
  useContext,
  useMemo,
  useState,
} from "react";
import { useSupportInbox } from "@/hooks/use-support-inbox";
import { useOnboardingState } from "@/lib/onboarding-state";
import { usDesktopProjectKey } from "@/lib/posthog-config";
import { SupportDialog } from "./support-dialog";

type Launcher = { unread: boolean; open: () => void };
const SupportContext = createContext<Launcher | null>(null);
export function useSupportLauncher() {
  return useContext(SupportContext);
}

export function SupportProvider({ children }: { children: ReactNode }) {
  const { loading, telemetryDisabled } = useOnboardingState();
  const [project] = useState(usDesktopProjectKey);
  const enabled = !!project && !loading && !telemetryDisabled;
  const inbox = useSupportInbox(enabled ? project : null);
  const { open, tickets } = inbox;
  const unread = tickets?.some((item) => item.unread) ?? false;
  const launcher = useMemo(
    () => (enabled ? { unread, open } : null),
    [enabled, unread, open],
  );
  return (
    <SupportContext.Provider value={launcher}>
      {children}
      {enabled && <SupportDialog inbox={inbox} />}
    </SupportContext.Provider>
  );
}
