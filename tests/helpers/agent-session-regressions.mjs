import { frame, reply } from "./ai-fixtures.mjs";

/** Match the host's identity event and ordered snapshot for the fixture reply. */
export function regressionSnapshot(current, restore = true) {
  const snapshot = structuredClone(current);
  snapshot.messages = snapshot.messages.flatMap((message) =>
    message.id === "answer" && message.role === "assistant"
      ? reply(message.content)
      : [message],
  );
  const value = frame(snapshot, restore);
  if (restore && snapshot.run && snapshot.records.some(({ id }) => id === "answer")) {
    value.events.splice(1, 0,
      { type: "TEXT_MESSAGE_START", messageId: "answer", role: "assistant" },
      { type: "TEXT_MESSAGE_END", messageId: "answer" },
    );
  }
  if (current.interrupts.length) {
    value.events.at(-1).outcome = { type: "interrupt", interrupts: current.interrupts };
  }
  return value;
}
