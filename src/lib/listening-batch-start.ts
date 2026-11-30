import { type BatchRequest_Deserialize, commands } from "./bindings";

type RangeRequest = Omit<BatchRequest_Deserialize, "requestId">;

// An unanswered request survives closing the queue or navigating to another book.
const unanswered = new Map<string, BatchRequest_Deserialize>();

export async function startListeningRange(input: RangeRequest) {
  let request = unanswered.get(input.projectId);
  if (
    !request ||
    request.firstChapterId !== input.firstChapterId ||
    request.count !== input.count
  ) {
    request = { ...input, requestId: crypto.randomUUID() };
    unanswered.set(input.projectId, request);
  }
  try {
    await commands.listeningBatchStart(request);
  } catch (error) {
    const accepted = await commands.listeningBatchStatus(
      request.projectId,
      request.requestId,
    );
    if (!accepted) throw error;
  }
  if (unanswered.get(input.projectId) === request)
    unanswered.delete(input.projectId);
}
