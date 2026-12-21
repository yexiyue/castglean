import { Trans, useLingui } from "@lingui/react/macro";
import type { VoiceAnalysis } from "@/lib/bindings";

const ages = {
  teens: "10–19",
  "20s": "20–29",
  "30s": "30–39",
  "40s": "40–49",
  "50s": "50–59",
  "60s": "60–69",
  "70+": "70+",
};

function direction(value: number): number {
  if (value >= 20) return 1;
  if (value <= -20) return -1;
  return 0;
}

function comparison(row: VoiceAnalysis): number | null {
  if (!row.ecapa_v1) return null;
  const [male, female] = row.ecapa_v1.map(direction);
  if (row.gender === "male") return male;
  if (row.gender === "female") return female;
  return male === female ? male : 0;
}

export function useVoiceAnalysisText() {
  const { t } = useLingui();
  return (row?: VoiceAnalysis | null): string => {
    if (!row) return "";
    const labels: string[] = [];
    if (row.gender) labels.push(row.gender === "male" ? t`男声` : t`女声`);
    if (row.band) {
      const age = ages[row.band];
      labels.push(t`听感约 ${age} 岁`);
    }
    const match = comparison(row);
    if (match === 1) labels.push(t`声线偏年轻`);
    if (match === -1) labels.push(t`声线偏成熟`);
    if (match === 0) labels.push(t`声线倾向不明显`);
    labels.push(`${row.hz} Hz`);
    if (row.span <= 7) labels.push(t`语调平稳`);
    else if (row.span >= 11) labels.push(t`语调起伏大`);
    else labels.push(t`语调起伏适中`);
    if (row.balance <= -20) labels.push(t`高频较少`);
    else if (row.balance >= -14) labels.push(t`高频较多`);
    else labels.push(t`高频适中`);
    return labels.join(" · ");
  };
}

export function VoiceAnalysisLine({ row }: { row?: VoiceAnalysis | null }) {
  const text = useVoiceAnalysisText();
  if (!row) return null;
  return (
    <p
      data-slot="voice-analysis"
      className="text-xs leading-5 wrap-anywhere text-muted-foreground"
    >
      <span className="font-medium text-foreground">
        <Trans>听感估计</Trans>
      </span>
      {" · "}
      {text(row)}
    </p>
  );
}
