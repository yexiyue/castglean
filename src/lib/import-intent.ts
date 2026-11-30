/** A one-shot handoff from the desktop library to the import route. */
type ImportIntent = { kind: "choose" } | { kind: "drop"; paths: string[] };
let next: ImportIntent | null = null;
export function openImport(intent: ImportIntent) {
  next = intent;
}
export function takeImport() {
  const intent = next;
  next = null;
  return intent;
}
