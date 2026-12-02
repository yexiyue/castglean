import { Plural, Trans, useLingui } from "@lingui/react/macro";
import { useState } from "react";
import { AppState } from "@/components/app-state";
import { ChevronRightIcon } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { SearchInput } from "@/components/ui/search-input";
import type {
  LlmConnection,
  LlmModel,
  LlmProtocol,
  LlmSnapshot,
  ModelSelection,
} from "@/lib/bindings";
import { matchesLlmModel } from "./llm-model-label";
import { LlmModelProbeRow, type ProbeProgress } from "./llm-model-probe-row";

export type ProbeRun = ProbeProgress & {
  connectionId: string;
  modelId: string;
  revision: number;
};

const protocolLabels: Record<LlmProtocol, string> = {
  openai: "OpenAI Compatible",
  anthropic: "Anthropic",
  gemini: "Gemini",
};

export function LlmConnectionList({
  idPrefix,
  snapshot,
  onDetail,
}: {
  idPrefix: string;
  snapshot: LlmSnapshot;
  onDetail: (id: string) => void;
}) {
  return (
    <>
      {snapshot.connections.length ? (
        <ul className="list-disc divide-y divide-border border-y marker:text-transparent">
          {snapshot.connections.map((connection) => {
            const defaultModel =
              snapshot.defaultModel?.connectionId === connection.id
                ? connection.models.find(
                    (model) => model.id === snapshot.defaultModel?.modelId,
                  )
                : null;
            const count = connection.models.length;
            return (
              <li key={connection.id}>
                <Button
                  id={`${idPrefix}-connection-${connection.id}`}
                  variant="ghost"
                  className="h-auto min-h-13 w-full justify-start rounded-none px-3 py-2 text-left"
                  onClick={() => onDetail(connection.id)}
                >
                  <span className="min-w-0 flex-1">
                    <span className="block wrap-anywhere">
                      {connection.name}
                    </span>
                    <span className="block text-xs/5 font-normal wrap-anywhere text-muted-foreground">
                      {defaultModel ? (
                        <Trans comment="服务连接摘要中显示当前全局默认模型">
                          默认 · {defaultModel.name}
                        </Trans>
                      ) : (
                        protocolLabels[connection.protocol]
                      )}
                    </span>
                  </span>
                  <span className="text-xs font-normal text-muted-foreground">
                    <Plural value={count} one="# 个模型" other="# 个模型" />
                  </span>
                  <ChevronRightIcon
                    aria-hidden
                    className="text-muted-foreground"
                  />
                </Button>
              </li>
            );
          })}
        </ul>
      ) : (
        <AppState
          kind="empty"
          title={<Trans>尚未添加连接</Trans>}
          description={
            <Trans>添加文本模型连接后，工程助手可使用模型进行章节分析。</Trans>
          }
        />
      )}
    </>
  );
}

export function LlmConnectionDetail({
  idPrefix,
  detail,
  initialModelId,
  defaultModel,
  probeRun,
  busy,
  onEdit,
  onEditModel,
  onDelete,
  onDefault,
  onCancel,
  onTest,
}: {
  idPrefix: string;
  detail?: LlmConnection | null;
  initialModelId?: string;
  defaultModel?: ModelSelection | null;
  probeRun: ProbeRun | null;
  busy: boolean;
  onEdit: (connection: LlmConnection) => void;
  onEditModel: (connection: LlmConnection, model: LlmModel) => void;
  onDelete: (connection: LlmConnection) => void;
  onDefault: (selected: ModelSelection) => void;
  onCancel: () => void;
  onTest: (connection: LlmConnection, model: LlmModel) => void;
}) {
  const { t } = useLingui();
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [openModel, setOpenModel] = useState(initialModelId ?? null);
  const [query, setQuery] = useState("");
  const matchingModels =
    detail?.models.filter((model) => matchesLlmModel(model, query)) ?? [];
  return (
    <div className="space-y-4">
      {detail ? (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="min-w-0 text-xs/5 wrap-anywhere text-muted-foreground">
              {protocolLabels[detail.protocol]} · {detail.endpoint}
            </p>
            <div className="flex items-center gap-1">
              <Button
                id={`${idPrefix}-edit`}
                variant="outline"
                size="sm"
                disabled={busy}
                onClick={() => onEdit(detail)}
              >
                <Trans comment="编辑当前已保存的 LLM 连接">编辑连接</Trans>
              </Button>
              <Button
                variant="ghost"
                size="sm"
                disabled={busy}
                onClick={() => setConfirmDelete(true)}
              >
                <Trans comment="删除 LLM 连接">删除</Trans>
              </Button>
            </div>
          </div>
          {confirmDelete ? (
            <div className="flex flex-wrap items-center gap-2 border-y py-2 text-sm">
              <span>
                <Trans>
                  删除此连接及其密钥？此连接下的模型配置和能力测试记录也会删除。
                </Trans>
              </span>
              <Button
                variant="destructive"
                disabled={busy}
                onClick={() => onDelete(detail)}
              >
                <Trans comment="确认删除 LLM 连接">确认删除</Trans>
              </Button>
              <Button
                variant="ghost"
                disabled={busy}
                onClick={() => setConfirmDelete(false)}
              >
                <Trans comment="取消删除连接">取消</Trans>
              </Button>
            </div>
          ) : null}
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-medium">
                <Trans context="LLM service model list">模型</Trans>
              </h3>
              {detail.models.length > 1 || query ? (
                <SearchInput
                  value={query}
                  disabled={busy}
                  className="max-w-xs flex-1 basis-48"
                  aria-label={t({
                    message: "搜索模型",
                    comment: "按显示名称或模型 ID 筛选文本模型",
                  })}
                  placeholder={t({
                    message: "搜索模型名称或 ID…",
                    comment: "模型列表搜索框提示",
                  })}
                  onValueChange={setQuery}
                />
              ) : null}
            </div>
            {matchingModels.length ? (
              <ul className="list-disc divide-y divide-border border-y marker:text-transparent">
                {matchingModels.map((model) => (
                  <li key={model.id}>
                    <LlmModelProbeRow
                      id={`${idPrefix}-model-${model.id}`}
                      connection={detail}
                      model={model}
                      open={openModel === model.id}
                      onOpenChange={(open) =>
                        setOpenModel(open ? model.id : null)
                      }
                      onEdit={() => onEditModel(detail, model)}
                      isDefault={
                        defaultModel?.connectionId === detail.id &&
                        defaultModel.modelId === model.id
                      }
                      progress={
                        probeRun?.connectionId === detail.id &&
                        probeRun.modelId === model.id &&
                        probeRun.revision === detail.revision
                          ? probeRun
                          : null
                      }
                      busy={busy}
                      onDefault={() =>
                        onDefault({
                          connectionId: detail.id,
                          modelId: model.id,
                        })
                      }
                      onCancel={onCancel}
                      onTest={() => onTest(detail, model)}
                    />
                  </li>
                ))}
              </ul>
            ) : detail.models.length ? (
              <AppState
                kind="search"
                compact
                title={<Trans>当前筛选下没有匹配的模型。</Trans>}
              />
            ) : (
              <p className="border-t py-3 text-sm text-muted-foreground">
                <Trans>尚未添加模型。编辑连接可获取或手动添加模型。</Trans>
              </p>
            )}
          </div>
        </>
      ) : (
        <p className="text-sm text-muted-foreground">
          <Trans>此连接已不存在。</Trans>
        </p>
      )}
    </div>
  );
}
