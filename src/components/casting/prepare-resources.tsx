import { Trans, useLingui } from "@lingui/react/macro";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { NativeSelect } from "@/components/ui/native-select";
import { ImportVoiceDialog } from "@/components/voices/import-voice-dialog";
import { VoiceTransferTasks } from "@/components/voices/voice-transfer-tasks";
import { useVoiceTransfers } from "@/hooks/use-voice-transfers";
import {
  type BindingStateView_Serialize,
  type BindingTarget,
  commands,
  type ModelEntry,
  type SuggestionView_Serialize,
} from "@/lib/bindings";
import {
  type Preparation,
  planResources,
  type ResourceChoice,
} from "@/lib/casting-preparation";
import { modelId, resourceLabel } from "@/lib/models";
import { voiceImportSettled } from "@/lib/voices";

type Props = {
  projectId: string;
  suggestion: SuggestionView_Serialize;
  bindings: BindingStateView_Serialize[];
  models: ModelEntry[];
  title: (target: BindingTarget) => string;
  refresh: () => Promise<void>;
  disabled: boolean;
};

export function PrepareResources({
  projectId,
  suggestion,
  bindings,
  models,
  title,
  refresh,
  disabled,
}: Props) {
  const { t } = useLingui();
  const [open, setOpen] = useState(false);
  const [checking, setChecking] = useState(false);
  const [selected, setSelected] = useState<Record<string, string>>({});
  const [plan, setPlan] = useState<Preparation>();
  const [results, setResults] = useState(false);
  const [showImport, setShowImport] = useState(false);
  const [failed, setFailed] = useState(false);
  const transfers = useVoiceTransfers();
  const revision = useRef(transfers.revision);
  useEffect(() => {
    if (revision.current !== transfers.revision) {
      revision.current = transfers.revision;
      void refresh();
    }
  }, [transfers.revision, refresh]);
  const rows = suggestion.targets
    .map(({ target, voiceCandidates, missingVoices }) => {
      const options = new Map<string, ResourceChoice & { model: ModelEntry }>();
      for (const candidate of voiceCandidates) {
        const v = candidate.voice;
        if (candidate.validity !== "valid" || v.kind !== "preset") continue;
        const model = models.find(
          (m) => m.backend === v.backend && m.model === v.model,
        );
        if (
          model &&
          model.resource !== "Ready" &&
          model.available_devices.length
        )
          options.set(JSON.stringify(["model", model.backend, model.model]), {
            target,
            model,
          });
      }
      for (const voice of missingVoices ?? []) {
        for (const model of models) {
          if (
            !voice.models.includes(modelId(model)) ||
            !model.capabilities.reference_cloning ||
            !model.available_devices.some((d) => d === "Cpu" || d === "Metal")
          )
            continue;
          options.set(
            JSON.stringify(["official", voice.id, model.backend, model.model]),
            { target, voice, model },
          );
        }
      }
      return { target, key: JSON.stringify(target), options };
    })
    .filter((r) => r.options.size > 0);
  const choices = rows.flatMap(
    (row) => row.options.get(selected[row.key]) ?? [],
  );
  async function review() {
    setChecking(true);
    setFailed(false);
    try {
      const next = await planResources(commands, choices, bindings);
      setOpen(false);
      if (!next.voices.length && !next.plans.length) {
        await refresh();
        return;
      }
      setPlan(next);
      setShowImport(true);
    } catch {
      setFailed(true);
    } finally {
      setChecking(false);
    }
  }
  return (
    <>
      {rows.length > 0 &&
        !suggestion.charactersStale &&
        !suggestion.catalogStale && (
          <Button
            size="xs"
            className="ml-auto"
            variant="outline"
            disabled={disabled || transfers.busy}
            onClick={() => {
              setOpen(true);
              setFailed(false);
              setSelected({});
            }}
          >
            <Trans>准备选角资源</Trans>
          </Button>
        )}
      <Dialog
        open={open}
        onOpenChange={(next) => {
          if (!checking) setOpen(next);
        }}
      >
        <DialogContent scrollable="large">
          <DialogHeader>
            <DialogTitle>
              <Trans>准备选角资源</Trans>
            </DialogTitle>
          </DialogHeader>
          <div className="min-h-0 space-y-3 overflow-y-auto overscroll-contain px-5 py-4">
            <DialogDescription>
              <Trans>下载后请手动采用，当前绑定会保留。</Trans>
            </DialogDescription>
            {rows.map(({ key, target, options }) => (
              <div key={key} className="space-y-1 text-sm">
                <p>{title(target)}</p>
                <NativeSelect
                  aria-label={t`为${title(target)}准备资源`}
                  className="w-full"
                  value={selected[key] ?? ""}
                  disabled={checking}
                  onChange={(e) =>
                    setSelected({ ...selected, [key]: e.target.value })
                  }
                >
                  <option value="">
                    <Trans>暂不准备</Trans>
                  </option>
                  {[...options].map(([id, choice]) => (
                    <option key={id} value={id}>
                      {choice.voice ? `${choice.voice.name} · ` : ""}
                      {choice.model.name} ·{" "}
                      {t(resourceLabel(choice.model.resource))}
                    </option>
                  ))}
                </NativeSelect>
              </div>
            ))}
          </div>
          {failed && (
            <p role="alert" className="px-5 pb-3 text-sm text-destructive">
              <Trans>无法读取资源计划，请重试。</Trans>
            </p>
          )}
          <DialogFooter>
            <Button
              disabled={checking || !choices.length}
              onClick={() => void review()}
            >
              <Trans>核对下载内容</Trans>
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {plan && (
        <>
          <ImportVoiceDialog
            open={showImport}
            transfers={transfers}
            official={plan.voices}
            preparation={{ plan, projectId, refresh }}
            onOpenChange={setShowImport}
          />
          {!showImport &&
            transfers.tasks.some(
              (item) => item.kind !== "Export" && !voiceImportSettled(item),
            ) && (
              <>
                <Button
                  variant="ghost"
                  size="xs"
                  onClick={() => setResults(true)}
                >
                  <Trans>导入结果</Trans>
                </Button>
                <Dialog open={results} onOpenChange={setResults}>
                  <DialogContent scrollable="large">
                    <DialogHeader>
                      <DialogTitle>
                        <Trans>导入结果</Trans>
                      </DialogTitle>
                    </DialogHeader>
                    <div className="min-h-0 overflow-y-auto overscroll-contain px-5 py-4">
                      <VoiceTransferTasks
                        transfers={transfers}
                        nonExportOnly
                        onPreview={() => {
                          setResults(false);
                          setShowImport(true);
                        }}
                      />
                    </div>
                  </DialogContent>
                </Dialog>
              </>
            )}
        </>
      )}
    </>
  );
}
