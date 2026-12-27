import { Trans, useLingui } from "@lingui/react/macro";
import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  commands,
  type ReferenceEdit,
  type ReferenceSet,
} from "@/lib/bindings";
import { useWorkspaceState } from "@/lib/desktop-session";

// Reuse a temporary audition while this version is open in the studio.
export function useReferenceAuditions() {
  return useWorkspaceState<Record<string, string>>(
    "voices",
    "reference-auditions",
    {},
  );
}

export function useReferenceSet(id: string) {
  const { t } = useLingui();
  const [data, setData] = useState<ReferenceSet>();
  const [failure, setFailure] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [conflict, setConflict] = useState(false);
  const lock = useRef(false);
  const retry = useRef<{ request: string; key: string } | null>(null);

  const generation = useRef(0);
  const read = useCallback(async () => {
    const request = ++generation.current;
    setLoading(true);
    setFailure("");
    try {
      const next = await commands.referenceSet(id);
      if (request !== generation.current) return;
      setData(next);
      setConflict(false);
    } catch (cause) {
      if (request !== generation.current) return;
      setData(undefined);
      setFailure(
        cause === "protected"
          ? t`此音色不支持编辑参考版本，请选择个人克隆音色。`
          : t`无法读取参考版本。请检查音色文件后重试。`,
      );
    } finally {
      if (request === generation.current) setLoading(false);
    }
  }, [id, t]);
  useEffect(() => {
    void read();
    return () => {
      generation.current++;
    };
  }, [read]);

  async function edit(change: ReferenceEdit) {
    if (!data || loading || conflict || lock.current) return;
    lock.current = true;
    setSaving(true);
    setFailure("");
    // A lost reply must be retried with the same operation key and revision.
    const request = JSON.stringify([id, data.revision, change]);
    if (retry.current?.request !== request)
      retry.current = { request, key: crypto.randomUUID() };
    try {
      const next = await commands.editReferenceSet(
        id,
        data.revision,
        retry.current.key,
        change,
      );
      retry.current = null;
      setData(next);
      return next;
    } catch (cause) {
      switch (cause) {
        case "invalid":
          setFailure(t`请使用 1 至 60 个字符作为版本名称。`);
          break;
        case "limit":
          setFailure(
            t`每个音色最多保留 16 个参考版本。请先删除不再使用的版本。`,
          );
          break;
        case "duplicate":
          setFailure(
            t`这个音色已有相同的参考录音和转写。请在音色库中管理已有版本。`,
          );
          break;
        case "unheard":
          setFailure(t`请先播放这个版本的合成试听，再确认听感。`);
          break;
        case "protected":
          if (change.type === "add") {
            setFailure(t`请使用有权使用且尚未保存的克隆候选。`);
            break;
          }
          setFailure(
            t`请先更换默认版本或清除情绪映射。初始录音只能随整个音色删除。`,
          );
          break;
        case "referenced":
          setFailure(
            t`该版本仍在使用。请检查情绪映射和工程中的音色绑定，解除引用后重试。`,
          );
          break;
        case "busy":
          setFailure(t`音色正在使用中。请停止播放或等待相关任务完成后重试。`);
          break;
        case "conflict":
          setConflict(true);
          setFailure(t`参考版本已更改。请重新读取并核对后再提交。`);
          break;
        case "unavailable":
          setFailure(
            change.type === "confirm"
              ? t`未能确认听感。请生成并播放这个版本的合成试听后重试。`
              : t`参考录音不可用。请检查录音和使用权限后重试。`,
          );
          break;
        default:
          setFailure(t`无法确认更改是否保存。请重新读取核对，或重试本次操作。`);
      }
    } finally {
      lock.current = false;
      setSaving(false);
    }
  }

  const feedback = loading ? (
    <p role="status">
      <Trans>正在读取参考版本…</Trans>
    </p>
  ) : failure ? (
    <div role="alert" className="flex flex-wrap items-center gap-2">
      <p className="text-sm text-destructive">{failure}</p>
      <Button
        size="sm"
        variant="outline"
        disabled={saving}
        onClick={() => void read()}
      >
        <Trans>重新读取</Trans>
      </Button>
    </div>
  ) : null;
  return {
    data,
    edit,
    feedback,
    saving,
    loading,
    conflict,
    clearFailure: () => {
      if (!conflict) setFailure("");
    },
  };
}

export function labelTooLong(label: string) {
  return Array.from(label.trim()).length > 60;
}

export function versionName(set: ReferenceSet, id: string) {
  const index = set.versions.findIndex((item) => item.id === id);
  if (index < 0) return "—";
  const label = set.versions[index].label;
  return set.versions.some((item) => item.id !== id && item.label === label)
    ? `${label} (${index + 1})`
    : label;
}
