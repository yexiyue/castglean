import { useAuiState } from "@assistant-ui/react";
import { createContext, type ReactNode, useContext } from "react";
import { latestWorkingActivityIndex } from "@/components/assistant-ui/utils/activity";
import { ShimmerLabel } from "./surfaces";

const LiveActivityContext = createContext<{
  index: number;
  tailIndex: number;
  running: boolean;
  toolCallId?: string | undefined;
  progress?: ReactNode;
} | null>(null);

export function ReplyActivityProvider({
  children,
  hostRunning,
  progress,
}: {
  children: ReactNode;
  hostRunning?: boolean | undefined;
  progress?: ReactNode;
}) {
  const runtimeRunning = useAuiState(
    (s) => s.message.status?.type === "running",
  );
  // Observer handoff can briefly settle the runtime before the same host run replays.
  const running = hostRunning ?? runtimeRunning;
  const index = useAuiState((s) =>
    running ? latestWorkingActivityIndex(s.message.parts) : -1,
  );
  const tailIndex = useAuiState((s) => {
    if (!running) return -1;
    for (let i = s.message.parts.length - 1; i >= 0; i--) {
      const part = s.message.parts[i];
      if (part && (part.type !== "text" || part.text.trim())) return i;
    }
    return -1;
  });
  const toolCallId = useAuiState((s) => {
    const part = s.message.parts[index];
    return part?.type === "tool-call" ? part.toolCallId : undefined;
  });
  return (
    <LiveActivityContext.Provider
      value={{ index, tailIndex, running, toolCallId, progress }}
    >
      {children}
    </LiveActivityContext.Provider>
  );
}

export const useLiveActivity = () => useContext(LiveActivityContext);

export function LiveActivityLabel({ children }: { children: ReactNode }) {
  return (
    <ShimmerLabel data-slot="live-activity-label">{children}</ShimmerLabel>
  );
}
