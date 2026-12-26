import type {
  BindingStateView_Serialize,
  BindingTarget,
  commands,
  ModelEntry,
  ModelPreparationPlan_Serialize,
  OfficialVoice,
} from "./bindings";

type Host = Pick<
  typeof commands,
  | "modelPreparationPlan"
  | "voiceBindingBindings"
  | "listModels"
  | "prepareModel"
  | "cancelPrepare"
  | "officialVoiceCatalog"
>;
type Model = Pick<ModelEntry, "model" | "backend" | "name">;
type Binding = Pick<
  BindingStateView_Serialize,
  "target" | "bindingId" | "revision"
>;
export type ResourceChoice = {
  target: BindingTarget;
  model: Model;
  voice?: OfficialVoice;
};

function key(target: BindingTarget) {
  return target.kind === "narrator"
    ? "narrator"
    : `character:${target.character_id}`;
}
function versions(targets: BindingTarget[], rows: Binding[]) {
  const map = new Map(
    rows.map((row) => [key(row.target), [row.bindingId, row.revision]]),
  );
  return JSON.stringify(targets.map((t) => map.get(key(t)) ?? null));
}

function verifyModels(
  choices: ResourceChoice[],
  inventory: ModelEntry[],
  requireReady: boolean,
) {
  for (const { model, voice } of choices) {
    const entry = inventory.find(
      (m) => m.backend === model.backend && m.model === model.model,
    );
    if (
      entry?.purpose !== "speech" ||
      !entry.available_devices.length ||
      (requireReady && entry.resource !== "Ready")
    )
      throw Error("unavailable");
    if (
      voice &&
      (!entry.capabilities.reference_cloning ||
        !entry.available_devices.some((d) => d === "Cpu" || d === "Metal") ||
        !voice.models.includes(`${entry.backend}/${entry.model}`))
    )
      throw Error("changed");
  }
}

export async function planResources(
  host: Host,
  choices: ResourceChoice[],
  bindings: Binding[],
) {
  const voices = new Map<string, OfficialVoice>();
  const models = new Map<string, Model>();
  const targets = choices.map((c) => c.target);
  for (const { model, voice } of choices) {
    if (voice && !voice.installed) voices.set(voice.id, voice);
    models.set(JSON.stringify([model.backend, model.model]), model);
  }
  const inventory = await host.listModels(null, null);
  verifyModels(choices, inventory, false);
  const plans: { model: Model; plan: ModelPreparationPlan_Serialize }[] = [];
  let bytes: number | null = [...voices.values()].reduce(
    (sum, v) => sum + v.bytes,
    0,
  );
  for (const model of models.values()) {
    const entry = inventory.find(
      (m) => m.backend === model.backend && m.model === model.model,
    );
    if (!entry) throw Error("unavailable");
    if (entry.resource === "Ready") continue;
    const plan = await host.modelPreparationPlan(
      model.backend,
      model.model || null,
    );
    plans.push({ model, plan });
    bytes =
      bytes === null || plan.download_bytes === null
        ? null
        : bytes + plan.download_bytes;
  }
  return {
    choices,
    targets,
    snapshot: versions(targets, bindings),
    voices: [...voices.values()],
    plans,
    bytes,
  };
}

export type Preparation = Awaited<ReturnType<typeof planResources>>;
export async function assertCurrent(
  host: Host,
  projectId: string,
  plan: Preparation,
) {
  if (
    versions(plan.targets, await host.voiceBindingBindings(projectId)) !==
    plan.snapshot
  )
    throw Error("changed");
}

export type ModelPreparationProgress = {
  name: string;
  resource?: ModelEntry["resource"];
};

export async function prepareModels(
  host: Host,
  projectId: string,
  plan: Preparation,
  signal: AbortSignal,
  onProgress: (progress: ModelPreparationProgress) => void,
) {
  const check = async () => {
    signal.throwIfAborted();
    await assertCurrent(host, projectId, plan);
    signal.throwIfAborted();
  };
  await check();
  for (const { model, plan: storage } of plan.plans) {
    onProgress({ name: model.name });
    const result = await host.prepareModel(
      model.backend,
      model.model || null,
      storage.fingerprint,
    );
    if (result === "PlanChanged") throw Error("changed");
    if (typeof result === "object") throw Error("space");
    const cancel = () => {
      if (result === "Started")
        void host.cancelPrepare(model.backend, model.model).catch(() => {});
    };
    if (signal.aborted) cancel();
    signal.addEventListener("abort", cancel, { once: true });
    try {
      while (true) {
        signal.throwIfAborted();
        const entries = await host.listModels(model.backend, model.model);
        const state = entries.find(
          (m) => m.backend === model.backend && m.model === model.model,
        )?.resource;
        signal.throwIfAborted();
        if (state === "Ready") break;
        if (!state || !("Downloading" in state || "Preparing" in state))
          throw Error("incomplete");
        onProgress({ name: model.name, resource: state });
        await new Promise((resolve) => setTimeout(resolve, 1500));
      }
    } finally {
      signal.removeEventListener("abort", cancel);
    }
    await check();
  }
  verifyModels(plan.choices, await host.listModels(null, null), true);
  await check();
  if (plan.voices.length) {
    const current = await host.officialVoiceCatalog();
    if (
      !current ||
      plan.voices.some(
        (v) =>
          !current.voices.some(
            (c) =>
              c.id === v.id &&
              !c.installed &&
              c.bytes === v.bytes &&
              JSON.stringify(c.models) === JSON.stringify(v.models) &&
              c.terms === v.terms &&
              c.attribution === v.attribution,
          ),
      )
    )
      throw Error("changed");
    await check();
  }
}
