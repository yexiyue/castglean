import { Trans, useLingui } from "@lingui/react/macro";
import { type ReactNode, useId } from "react";
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import type {
  ProfileView_Serialize,
  VoiceAge,
  VoiceGender,
} from "@/lib/bindings";

/** The gender automatic voice matching should aim for. Advice, not identity. */
export function CharacterVoiceGender({
  title,
  profile,
  disabled,
  onAgeChange,
  onChange,
}: {
  /** Character name; it reaches the accessible name only. */
  title: string;
  profile: ProfileView_Serialize | null;
  disabled: boolean;
  onAgeChange: (age: VoiceAge | null) => void;
  onChange: (gender: VoiceGender | null) => void;
}) {
  const { t } = useLingui();
  const id = useId();
  const ageId = useId();
  const bands: Record<VoiceAge, string> = {
    child: t`儿童`,
    teen: t`少年`,
    youngAdult: t`青年`,
    middleAged: t`中年`,
    senior: t`老年`,
  };
  const years = profile?.traits.actualAge;
  const manual = profile?.evidence.humanAge;
  const band = profile?.targetAge;
  const ageNote = [
    years != null ? t`原文 ${years} 岁` : null,
    band ? bands[band] : t`听感年龄未知`,
    manual ? t`人工设置` : band ? t`来自归属分析` : null,
    profile?.conflicts.length ? t`分析结果有分歧，请复核` : null,
  ]
    .filter(Boolean)
    .join(" · ");
  const effective = profile?.effectiveGender;
  const analyzed = profile?.gender.analysis?.value;
  const genderLabel = (gender: VoiceGender) =>
    gender === "female"
      ? t({ message: "女声", comment: "按女声预置音色为角色选角" })
      : t({ message: "男声", comment: "按男声预置音色为角色选角" });
  const effectiveLabel = effective ? genderLabel(effective.value) : null;
  const analyzedLabel = analyzed ? genderLabel(analyzed) : null;

  let status: ReactNode;
  if (!effective) {
    status = <Trans>尚未识别配音性别</Trans>;
  } else if (effective.source === "analysis") {
    status = <Trans>{effectiveLabel} · 来自归属分析</Trans>;
  } else if (analyzedLabel && analyzed !== effective.value) {
    status = (
      <Trans>
        {effectiveLabel} · 人工设置（分析为{analyzedLabel}）
      </Trans>
    );
  } else {
    status = <Trans>{effectiveLabel} · 人工设置</Trans>;
  }

  return (
    <FieldGroup>
      <Field orientation="responsive">
        <FieldContent className="min-w-0">
          <FieldLabel htmlFor={id}>
            <Trans comment="角色选角时用于筛选音色的性别，不是角色身份字段">
              配音性别
            </Trans>
          </FieldLabel>
          <FieldDescription
            id={`${id}-source`}
            role="status"
            className="text-xs"
          >
            {status}
          </FieldDescription>
        </FieldContent>
        <NativeSelect
          id={id}
          className="shrink-0"
          aria-label={t`${title} 的配音性别`}
          aria-describedby={`${id}-source`}
          value={profile?.gender.human ?? ""}
          disabled={disabled}
          onChange={(event) => {
            const { value } = event.currentTarget;
            onChange(value === "female" || value === "male" ? value : null);
          }}
        >
          <NativeSelectOption value="">{t`跟随分析`}</NativeSelectOption>
          <NativeSelectOption value="female">
            {genderLabel("female")}
          </NativeSelectOption>
          <NativeSelectOption value="male">
            {genderLabel("male")}
          </NativeSelectOption>
        </NativeSelect>
      </Field>
      <Field orientation="responsive">
        <FieldContent className="min-w-0">
          <FieldLabel htmlFor={ageId}>
            <Trans>听感年龄</Trans>
          </FieldLabel>
          <FieldDescription
            id={`${ageId}-source`}
            role="status"
            className="text-xs"
          >
            {ageNote}
          </FieldDescription>
        </FieldContent>
        <NativeSelect
          id={ageId}
          className="shrink-0"
          aria-label={t`${title} 的听感年龄`}
          aria-describedby={`${ageId}-source`}
          value={manual ?? ""}
          disabled={disabled}
          onChange={(event) =>
            onAgeChange(
              (Object.keys(bands) as VoiceAge[]).find(
                (key) => key === event.currentTarget.value,
              ) ?? null,
            )
          }
        >
          <NativeSelectOption value="">{t`跟随分析`}</NativeSelectOption>
          {Object.entries(bands).map(([value, label]) => (
            <NativeSelectOption key={value} value={value}>
              {label}
            </NativeSelectOption>
          ))}
        </NativeSelect>
      </Field>
    </FieldGroup>
  );
}
