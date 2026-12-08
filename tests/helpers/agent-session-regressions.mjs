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
  const anchor = snapshot.records.findLast(({ role }) => role === "assistant");
  if (restore && snapshot.run && anchor) {
    value.events.splice(1, 0,
      { type: "TEXT_MESSAGE_START", messageId: anchor.id, role: "assistant" },
      { type: "TEXT_MESSAGE_END", messageId: anchor.id },
    );
  }
  if (current.interrupts.length) {
    value.events.at(-1).outcome = { type: "interrupt", interrupts: current.interrupts };
  }
  return value;
}
