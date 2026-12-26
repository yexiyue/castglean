import { Trans, useLingui } from "@lingui/react/macro";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SegmentedControl } from "@/components/ui/segmented-control";
import type { ListeningManagement } from "@/hooks/use-listening-management";

export function ListeningAheadSetting({
  management,
}: {
  management: ListeningManagement;
}) {
  const { t } = useLingui();
  const { ahead, setAhead, busy } = management;
  const [custom, setCustom] = useState(![0, 1, 3, 5].includes(ahead));
  const [count, setCount] = useState(String(ahead || 3));
  const valid = Number.isInteger(+count) && +count >= 1 && +count <= 20;
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-sm font-medium">
          <Trans>提前生成</Trans>
        </span>
        <SegmentedControl
          size="sm"
          aria-label={t`提前生成章数`}
          disabled={busy}
          value={custom ? "custom" : String(ahead)}
          options={[
            {
              value: "0",
              label: t({
                message: "关闭",
                context: "listening ahead disabled",
              }),
            },
            ...[1, 3, 5].map((n) => ({ value: String(n), label: t`${n} 章` })),
            { value: "custom", label: t`自定义` },
          ]}
          onValueChange={(value) => {
            setCustom(value === "custom");
            if (value !== "custom") setAhead(+value);
          }}
        />
      </div>
      {custom && (
        <div className="flex items-center justify-end gap-2">
          <Input
            className="h-7 w-20"
            aria-label={t`自定义提前章数`}
            type="number"
            min={1}
            max={20}
            value={count}
            onChange={(e) => setCount(e.target.value)}
          />
          <Button
            size="xs"
            variant="outline"
            disabled={busy || !valid || +count === ahead}
            onClick={() => setAhead(+count)}
          >
            <Trans>应用</Trans>
          </Button>
        </div>
      )}
      <p className="text-xs text-muted-foreground">
        <Trans>
          收听时自动准备后续 1–20
          章。会占用算力和磁盘，多角色分析可能产生在线费用。
        </Trans>
      </p>
      {management.error && (
        <p role="alert" className="text-xs text-destructive">
          {management.error}
        </p>
      )}
    </div>
  );
}
