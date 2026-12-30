import { Trans, useLingui } from "@lingui/react/macro";
import { useId } from "react";
import { Checkbox } from "@/components/ui/checkbox";
import { FieldLabel } from "@/components/ui/field";
import { Textarea } from "@/components/ui/textarea";

export type Review = {
  transcript: string;
  confirmed: boolean;
  rights: boolean;
};

export function ReviewFields({
  transcript,
  confirmed,
  rights,
  disabled,
  onChange,
  canConfirm = true,
}: Review & {
  disabled: boolean;
  canConfirm?: boolean;
  onChange: (value: Review) => void;
}) {
  const id = useId();
  const { t } = useLingui();
  return (
    <div className="grid min-w-0 gap-2">
      <FieldLabel htmlFor={id}>
        <Trans>逐字稿</Trans>
      </FieldLabel>
      <Textarea
        id={id}
        value={transcript}
        disabled={disabled}
        rows={2}
        className="max-h-24 min-h-14 text-sm"
        placeholder={t`请按实际录音填写`}
        onChange={(e) =>
          onChange({ transcript: e.target.value, confirmed: false, rights })
        }
      />
      <FieldLabel className="text-xs has-data-checked:bg-transparent">
        <Checkbox
          checked={confirmed}
          disabled={disabled || !canConfirm || !transcript.trim()}
          onCheckedChange={(value) =>
            onChange({ transcript, confirmed: value, rights })
          }
        />
        <Trans>我已核对逐字稿与录音一致</Trans>
      </FieldLabel>
      <FieldLabel className="text-xs has-data-checked:bg-transparent">
        <Checkbox
          checked={rights}
          disabled={disabled || !canConfirm}
          onCheckedChange={(value) =>
            onChange({ transcript, confirmed, rights: value })
          }
        />
        <Trans>我有权使用这段录音克隆声音</Trans>
      </FieldLabel>
    </div>
  );
}
