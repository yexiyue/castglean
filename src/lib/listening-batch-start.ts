import {
  type ListeningBatch_Serialize as Batch,
  commands,
  type BatchRequest_Deserialize as Request,
} from "./bindings";
import {
  acceptListeningRequest,
  reserveListeningRequest,
} from "./listening-batches";

type Input = Omit<Request, "requestId">;
type Attempt = { request: Request; pending?: Promise<Batch> };

// Keep the original ID and frozen input only while both the receipt and its status are unknown.
const unanswered = new Map<string, Attempt>();

export function startListeningRange(input: Input) {
  const key = JSON.stringify([
    input.projectId,
    input.firstChapterId,
    input.target,
  ]);
  const attempt = unanswered.get(key) ?? {
    request: { ...input, requestId: crypto.randomUUID() },
  };
  if (attempt.pending) return attempt.pending;
  unanswered.set(key, attempt);
  if (input.target.kind !== "prepare_range")
    reserveListeningRequest(input.projectId, attempt.request.requestId);
  attempt.pending = admit(key, attempt.request).finally(() => {
    attempt.pending = undefined;
  });
  return attempt.pending;
}

async function admit(key: string, request: Request) {
  let batch: Batch;
  try {
    batch = await commands.listeningBatchStart(request);
  } catch (error) {
    const saved = await commands.listeningBatchStatus(
      request.projectId,
      request.requestId,
    );
    if (!saved) {
      unanswered.delete(key);
      throw error;
    }
    batch = saved;
  }
  if (
    batch.id !== request.requestId ||
    batch.projectId !== request.projectId ||
    batch.chapters[0]?.chapterId !== request.firstChapterId ||
    (request.target.kind === "multi_role_chapter"
      ? batch.mode !== "multi_role" || batch.total !== 1
      : batch.total !== request.target.count)
  )
    throw new Error("Unexpected listening receipt");
  unanswered.delete(key);
  if (request.target.kind !== "prepare_range")
    acceptListeningRequest({ projectId: batch.projectId, batchId: batch.id });
  return batch;
}
