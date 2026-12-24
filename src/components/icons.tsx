import type { ComponentProps, ReactElement } from "react";

type IconProps = Pick<ComponentProps<"svg">, "className" | "strokeWidth"> & {
  "aria-hidden"?: true | "true";
  "data-icon"?: string;
  "data-slot"?: string;
};
export type AppIcon = (props: IconProps) => ReactElement;
type FillableIconProps = IconProps & { filled?: boolean };
export type FillableIcon = (props: FillableIconProps) => ReactElement;

function renderIcon(
  {
    className,
    strokeWidth = 1.35,
    "data-icon": placement,
    "data-slot": slot,
  }: IconProps,
  shape: ReactElement,
): ReactElement {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width={24}
      height={24}
      viewBox="0 0 16 16"
      className={className}
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      data-icon={placement}
      data-slot={slot}
    >
      {shape}
    </svg>
  );
}

// Artwork from https://iconmcp.com. See public/licenses/iconmcp.txt.
const chatBubble =
  "M4.25 3 L11.75 3 C12.855 3 13.75 3.895 13.75 5 L13.75 9.25 C13.75 10.355 12.855 11.25 11.75 11.25 L7.25 11.25 L4.25 13.75 L4.25 11.25 L3.25 11.25 C2.698 11.25 2.25 10.802 2.25 10.25 L2.25 5 C2.25 3.895 3.145 3 4.25 3 Z";

// IconMCP: ai-chat
export function AiChatIcon(props: IconProps) {
  return renderIcon(
    props,
    <>
      <path d={chatBubble} />
      <path d="M8 5.125 C8.2 6.425 8.7 6.925 10 7.125 C8.7 7.325 8.2 7.825 8 9.125 C7.8 7.825 7.3 7.325 6 7.125 C7.3 6.925 7.8 6.425 8 5.125 Z" />
    </>,
  );
}

// IconMCP: ai-comment
export function AiCommentIcon(props: IconProps) {
  return renderIcon(
    props,
    <>
      <path d="M5.13 12.98 A5.75 5.75 0 1 0 3.02 10.88 L2.25 13.75 Z" />
      <path d="M8 5.5 C8.25 7.125 8.875 7.75 10.5 8 C8.875 8.25 8.25 8.875 8 10.5 C7.75 8.875 7.125 8.25 5.5 8 C7.125 7.75 7.75 7.125 8 5.5 Z" />
    </>,
  );
}

// IconMCP: document-scan-ai
export function AiDocumentScanIcon(props: IconProps) {
  return renderIcon(
    props,
    <>
      <path d="M12.719 12.348 A2 2 0 0 1 10.75 14 L5.25 14 A2 2 0 0 1 3.281 12.348 M3.25 7.65 L3.25 4 A2 2 0 0 1 5.25 2 L10.75 2 A2 2 0 0 1 12.75 4 L12.75 7.65" />
      <path d="M8 3.5 Q8 5.5 10 5.5 Q8 5.5 8 7.5 Q8 5.5 6 5.5 Q8 5.5 8 3.5 Z" />
      <line x1="1.75" y1="10" x2="14.25" y2="10" />
    </>,
  );
}

// IconMCP: model-cube
const modelOutline =
  "M8.37 1.943 L13.32 4.526 C13.584 4.664 13.75 4.937 13.75 5.235 L13.75 10.765 C13.75 11.063 13.584 11.336 13.32 11.474 L8.37 14.057 C8.138 14.178 7.862 14.178 7.63 14.057 L2.68 11.474 C2.416 11.336 2.25 11.063 2.25 10.765 L2.25 5.235 C2.25 4.937 2.416 4.664 2.68 4.526 L7.63 1.943 C7.862 1.822 8.138 1.822 8.37 1.943 Z";
const modelSparkle =
  "M8 5.25 C8.275 7.037 8.963 7.725 10.75 8 C8.963 8.275 8.275 8.963 8 10.75 C7.725 8.963 7.037 8.275 5.25 8 C7.037 7.725 7.725 7.037 8 5.25 Z";

export function AiModelIcon({ filled, ...props }: FillableIconProps) {
  return renderIcon(
    props,
    <>
      <path d={modelOutline} />
      {filled ? (
        <path
          d={`${modelOutline} ${modelSparkle}`}
          fill="currentColor"
          fillRule="evenodd"
          stroke="none"
        />
      ) : (
        <path d={modelSparkle} />
      )}
    </>,
  );
}

// IconMCP: ai-voice
export function AiVoiceIcon(props: IconProps) {
  return renderIcon(
    props,
    <>
      <path d="M3.05 6 L4.75 6 L6.657 4.239 C7.17 3.766 8 4.13 8 4.827 L8 11.173 C8 11.87 7.17 12.234 6.657 11.761 L4.75 10 L3.05 10 C2.608 10 2.25 9.642 2.25 9.2 L2.25 6.8 C2.25 6.358 2.608 6 3.05 6 Z" />
      <path d="M12 6 C12.2 7.3 12.7 7.8 14 8 C12.7 8.2 12.2 8.7 12 10 C11.8 8.7 11.3 8.2 10 8 C11.3 7.8 11.8 7.3 12 6 Z" />
    </>,
  );
}

const rightArrow = (
  <>
    <line x1="2.75" y1="8" x2="13.25" y2="8" />
    <path d="M8.5 3.25 L13.25 8 L8.5 12.75" />
  </>
);

function renderRotatedIcon(
  props: IconProps,
  shape: ReactElement,
  angle: number,
): ReactElement {
  return renderIcon(props, <g transform={`rotate(${angle} 8 8)`}>{shape}</g>);
}

// IconMCP: arrow-down
export function ArrowDownIcon(props: IconProps) {
  return renderRotatedIcon(props, rightArrow, 90);
}

// IconMCP: arrow-left
export function ArrowLeftIcon(props: IconProps) {
  return renderRotatedIcon(props, rightArrow, 180);
}

// IconMCP: arrow-right
export function ArrowRightIcon(props: IconProps) {
  return renderIcon(props, rightArrow);
}

// IconMCP: arrow-up
export function ArrowUpIcon(props: IconProps) {
  return renderRotatedIcon(props, rightArrow, -90);
}

// IconMCP: audio-lines
export function AudioLinesIcon({ filled, ...props }: FillableIconProps) {
  return renderIcon(
    props,
    filled ? (
      <g fill="currentColor" stroke="none">
        <rect x="1.25" y="6.5" width="2" height="3" rx="1" />
        <rect x="4.125" y="4" width="2" height="8" rx="1" />
        <rect x="7" y="1.75" width="2" height="12.5" rx="1" />
        <rect x="9.875" y="4.75" width="2" height="6.5" rx="1" />
        <rect x="12.75" y="6.5" width="2" height="3" rx="1" />
      </g>
    ) : (
      <>
        <line x1="2.25" y1="7" x2="2.25" y2="9" />
        <line x1="5.125" y1="4.5" x2="5.125" y2="11.5" />
        <line x1="8" y1="2.25" x2="8" y2="13.75" />
        <line x1="10.875" y1="5.25" x2="10.875" y2="10.75" />
        <line x1="13.75" y1="7" x2="13.75" y2="9" />
      </>
    ),
  );
}

// IconMCP: audio-waveform
export function AudioWaveformIcon(props: IconProps) {
  return renderIcon(
    props,
    <path d="M1.75 9 L2.875 9 C3.496 9 4 8.496 4 7.875 L4 6.45 C4 5.787 4.537 5.25 5.2 5.25 L5.55 5.25 C6.213 5.25 6.75 5.787 6.75 6.45 L6.75 11.05 C6.75 11.713 7.287 12.25 7.95 12.25 L8.3 12.25 C8.963 12.25 9.5 11.713 9.5 11.05 L9.5 4.45 C9.5 3.787 10.037 3.25 10.7 3.25 L11.05 3.25 C11.713 3.25 12.25 3.787 12.25 4.45 L12.25 8 C12.25 8.552 12.698 9 13.25 9 L14.25 9" />,
  );
}

// IconMCP: ban
export function BanIcon(props: IconProps) {
  return renderIcon(
    props,
    <>
      <circle cx="8" cy="8" r="6" />
      <line x1="3.76" y1="3.76" x2="12.24" y2="12.24" />
    </>,
  );
}

// IconMCP: bar-chart
export function BarChartIcon(props: IconProps) {
  return renderIcon(
    props,
    <>
      <rect x="2.25" y="8.5" width="2" height="5" rx="0.6" />
      <rect x="7" y="2.5" width="2" height="11" rx="0.6" />
      <rect x="11.75" y="5.5" width="2" height="8" rx="0.6" />
    </>,
  );
}

// IconMCP: book-open
export function BookOpenIcon({ filled, ...props }: FillableIconProps) {
  return renderIcon(
    props,
    filled ? (
      <path
        d="M7.35 4 C5.95 3.2 4.1 2.7 2.2 2.7 A.85 .85 0 0 0 1.35 3.55 V11.85 A.85 .85 0 0 0 2.2 12.7 C4.1 12.7 5.95 13.05 7.35 13.9 Z M8.65 4 C10.05 3.2 11.9 2.7 13.8 2.7 A.85 .85 0 0 1 14.65 3.55 V11.85 A.85 .85 0 0 1 13.8 12.7 C11.9 12.7 10.05 13.05 8.65 13.9 Z"
        fill="currentColor"
        stroke="none"
      />
    ) : (
      <>
        <path d="M8 4 C6.5 3 4.5 2.75 2 2.75 V12.25 C4.5 12.25 6.5 12.5 8 13.5 C9.5 12.5 11.5 12.25 14 12.25 V2.75 C11.5 2.75 9.5 3 8 4 Z" />
        <line x1="8" y1="4" x2="8" y2="13.5" />
      </>
    ),
  );
}

// IconMCP: book-plus
export function BookPlusIcon(props: IconProps) {
  return renderIcon(
    props,
    <>
      <path d="M3.25 12.5 V3.5 A1.5 1.5 0 0 1 4.75 2 H12.75 V14 H4.75 A1.5 1.5 0 0 1 3.25 12.5 Z" />
      <path d="M3.25 12.5 A1.5 1.5 0 0 1 4.75 11 H12.75" />
      <line x1="8" y1="4.5" x2="8" y2="8.5" />
      <line x1="6" y1="6.5" x2="10" y2="6.5" />
    </>,
  );
}

// IconMCP: chat-branch
export function ChatBranchIcon(props: IconProps) {
  return renderIcon(
    props,
    <>
      <path d="M3.25 2.25 L8.75 2.25 C9.302 2.25 9.75 2.698 9.75 3.25 L9.75 6.25 C9.75 6.802 9.302 7.25 8.75 7.25 L5 7.25 L3.25 9 L3.25 7.25 L2.75 7.25 C2.474 7.25 2.25 7.026 2.25 6.75 L2.25 3.25 C2.25 2.698 2.698 2.25 3.25 2.25 Z" />
      <line x1="4.625" y1="10.125" x2="4.625" y2="13.875" />
      <path d="M4.625 10.125 C4.625 11.625 5.625 12.375 7.125 12.375 L7.575 12.375" />
      <path d="M10.125 9.875 L12.875 9.875 C13.427 9.875 13.875 10.323 13.875 10.875 L13.875 12.375 C13.875 12.927 13.427 13.375 12.875 13.375 L10.125 13.375 C9.573 13.375 9.125 12.927 9.125 12.375 L9.125 10.875 C9.125 10.323 9.573 9.875 10.125 9.875 Z" />
    </>,
  );
}

// IconMCP: check
export function CheckIcon(props: IconProps) {
  return renderIcon(props, <path d="M2.75 8.5 L6.25 12 L13.25 4.5" />);
}

const rightChevron = <path d="M5.875 3.75 L10.125 8 L5.875 12.25" />;

// IconMCP: chevron-down
export function ChevronDownIcon(props: IconProps) {
  return renderRotatedIcon(props, rightChevron, 90);
}

// IconMCP: chevron-left
export function ChevronLeftIcon(props: IconProps) {
  return renderRotatedIcon(props, rightChevron, 180);
}

// IconMCP: chevron-right
export function ChevronRightIcon(props: IconProps) {
  return renderIcon(props, rightChevron);
}

// IconMCP: chevron-up
export function ChevronUpIcon(props: IconProps) {
  return renderRotatedIcon(props, rightChevron, -90);
}

// IconMCP: alert-circle
export function CircleAlertIcon(props: IconProps) {
  return renderIcon(
    props,
    <>
      <circle cx="8" cy="8" r="6" />
      <line x1="8" y1="5.25" x2="8" y2="8.75" />
      <circle cx="8" cy="11.15" r="0.891" fill="currentColor" stroke="none" />
    </>,
  );
}

// IconMCP: circle-check
export function CircleCheckIcon(props: IconProps) {
  return renderIcon(
    props,
    <>
      <circle cx="8" cy="8" r="6" />
      <path d="M5.25 8.25 L7.25 10.25 L10.75 6.25" />
    </>,
  );
}

export function CircleDashedIcon(props: IconProps) {
  return renderIcon(
    props,
    <circle cx="8" cy="8" r="6" strokeDasharray="2.8 2.4" />,
  );
}

// IconMCP: help
export function CircleHelpIcon(props: IconProps) {
  return renderIcon(
    props,
    <>
      <circle cx="8" cy="8" r="6" />
      <path d="M6.25 6.4 A1.75 1.75 0 1 1 8.6 8.05 C8.25 8.2 8 8.55 8 8.95 V9.25" />
      <circle cx="8" cy="11.1" r="0.891" fill="currentColor" stroke="none" />
    </>,
  );
}

// IconMCP: minus-circle
export function CircleMinusIcon(props: IconProps) {
  return renderIcon(
    props,
    <>
      <circle cx="8" cy="8" r="6" />
      <line x1="5.25" y1="8" x2="10.75" y2="8" />
    </>,
  );
}

// IconMCP: x-circle
export function CircleXIcon(props: IconProps) {
  return renderIcon(
    props,
    <>
      <circle cx="8" cy="8" r="6" />
      <line x1="5.75" y1="5.75" x2="10.25" y2="10.25" />
      <line x1="10.25" y1="5.75" x2="5.75" y2="10.25" />
    </>,
  );
}

// IconMCP: clock
export function ClockIcon(props: IconProps) {
  return renderIcon(
    props,
    <>
      <circle cx="8" cy="8" r="6" />
      <path d="M8 4.75 L8 8 L10.5 9.5" />
    </>,
  );
}

// IconMCP: compass
export function CompassIcon(props: IconProps) {
  return renderIcon(
    props,
    <>
      <circle cx="8" cy="8" r="6" />
      <path d="M10.106 6.419 L9.063 8.853 C9.023 8.947 8.947 9.023 8.853 9.063 L6.419 10.106 C6.087 10.248 5.752 9.913 5.894 9.581 L6.937 7.147 C6.977 7.053 7.053 6.977 7.147 6.937 L9.581 5.894 C9.913 5.752 10.248 6.087 10.106 6.419 Z" />
    </>,
  );
}

// IconMCP: copy
export function CopyIcon(props: IconProps) {
  return renderIcon(
    props,
    <>
      <rect x="5.25" y="5.25" width="8.5" height="8.5" rx="2" />
      <path d="M3.5 10.75 L2.875 10.75 C2.53 10.75 2.25 10.47 2.25 10.125 L2.25 4.25 C2.25 3.145 3.145 2.25 4.25 2.25 L10.125 2.25 C10.47 2.25 10.75 2.53 10.75 2.875 L10.75 3.5" />
    </>,
  );
}

// IconMCP: cpu
export function CpuIcon(props: IconProps) {
  return renderIcon(
    props,
    <>
      <rect x="4" y="4" width="8" height="8" rx="2" />
      <rect x="6.25" y="6.25" width="3.5" height="3.5" rx="0.6" />
      <line x1="6.5" y1="1.75" x2="6.5" y2="4" />
      <line x1="9.5" y1="1.75" x2="9.5" y2="4" />
      <line x1="6.5" y1="12" x2="6.5" y2="14.25" />
      <line x1="9.5" y1="12" x2="9.5" y2="14.25" />
      <line x1="1.75" y1="6.5" x2="4" y2="6.5" />
      <line x1="1.75" y1="9.5" x2="4" y2="9.5" />
      <line x1="12" y1="6.5" x2="14.25" y2="6.5" />
      <line x1="12" y1="9.5" x2="14.25" y2="9.5" />
    </>,
  );
}

// IconMCP: download
export function DownloadIcon(props: IconProps) {
  return renderIcon(
    props,
    <>
      <line x1="8" y1="2.25" x2="8" y2="9.25" />
      <path d="M4.75 6 L8 9.25 L11.25 6" />
      <path d="M2.5 10.5 L2.5 12 C2.5 12.828 3.172 13.5 4 13.5 L12 13.5 C12.828 13.5 13.5 12.828 13.5 12 L13.5 10.5" />
    </>,
  );
}

// IconMCP: more-horizontal
export function EllipsisIcon(props: IconProps) {
  return renderIcon(
    props,
    <>
      <circle
        cx="3"
        cy="8"
        r="1.25"
        fill="currentColor"
        fillRule="evenodd"
        stroke="none"
      />
      <circle
        cx="8"
        cy="8"
        r="1.25"
        fill="currentColor"
        fillRule="evenodd"
        stroke="none"
      />
      <circle
        cx="13"
        cy="8"
        r="1.25"
        fill="currentColor"
        fillRule="evenodd"
        stroke="none"
      />
    </>,
  );
}

// IconMCP: external-link
export function ExternalLinkIcon(props: IconProps) {
  return renderIcon(
    props,
    <>
      <path d="M7 2.75 L4.75 2.75 C3.645 2.75 2.75 3.645 2.75 4.75 L2.75 11.25 C2.75 12.355 3.645 13.25 4.75 13.25 L11.25 13.25 C12.355 13.25 13.25 12.355 13.25 11.25 L13.25 9" />
      <line x1="7.5" y1="8.5" x2="13.25" y2="2.75" />
      <path d="M9.25 2.75 L13.25 2.75 L13.25 6.75" />
    </>,
  );
}

// IconMCP: file-audio
export function FileAudioIcon(props: IconProps) {
  return renderIcon(
    props,
    <>
      <path d="M5.25 2 L9 2 L12.75 5.75 L12.75 12 C12.75 13.105 11.855 14 10.75 14 L5.25 14 C4.145 14 3.25 13.105 3.25 12 L3.25 4 C3.25 2.895 4.145 2 5.25 2 Z" />
      <path d="M9 2 L9 4.75 C9 5.302 9.448 5.75 10 5.75 L12.75 5.75" />
      <path d="M8.25 11 L8.25 7.5 L10.5 8.25" />
      <circle cx="6.75" cy="11" r="1.5" />
    </>,
  );
}

// IconMCP: file-diff
export function FileDiffIcon(props: IconProps) {
  return renderIcon(
    props,
    <>
      <path d="M5.25 2 L9 2 L12.75 5.75 L12.75 12 C12.75 13.105 11.855 14 10.75 14 L5.25 14 C4.145 14 3.25 13.105 3.25 12 L3.25 4 C3.25 2.895 4.145 2 5.25 2 Z" />
      <path d="M9 2 L9 4.75 C9 5.302 9.448 5.75 10 5.75 L12.75 5.75" />
      <line x1="8" y1="6.5" x2="8" y2="9.5" />
      <line x1="6.5" y1="8" x2="9.5" y2="8" />
      <line x1="6.5" y1="11.75" x2="9.5" y2="11.75" />
    </>,
  );
}

// IconMCP: file-down
export function FileDownloadIcon(props: IconProps) {
  return renderIcon(
    props,
    <>
      <path d="M6.5 14 L4.875 14 C3.978 14 3.25 13.272 3.25 12.375 L3.25 4 C3.25 2.895 4.145 2 5.25 2 L9 2 L12.75 5.75 L12.75 7" />
      <path d="M9 2 L9 4.75 C9 5.302 9.448 5.75 10 5.75 L12.75 5.75" />
      <line x1="11.75" y1="10" x2="11.75" y2="14" />
      <path d="M10 12.25 L11.75 14 L13.5 12.25" />
    </>,
  );
}

// IconMCP: file-plus
export function FilePlusIcon(props: IconProps) {
  return renderIcon(
    props,
    <>
      <path d="M5.25 2 L9 2 L12.75 5.75 L12.75 12 C12.75 13.105 11.855 14 10.75 14 L5.25 14 C4.145 14 3.25 13.105 3.25 12 L3.25 4 C3.25 2.895 4.145 2 5.25 2 Z" />
      <path d="M9 2 L9 4.75 C9 5.302 9.448 5.75 10 5.75 L12.75 5.75" />
      <line x1="8" y1="7.75" x2="8" y2="11.75" />
      <line x1="6" y1="9.75" x2="10" y2="9.75" />
    </>,
  );
}

// IconMCP: file-split
export function FileSplitIcon(props: IconProps) {
  return renderIcon(
    props,
    <>
      <path d="M3.25 8.5 L3.25 4 C3.25 2.895 4.145 2 5.25 2 L9 2 L12.75 5.75 L12.75 8.5 L3.25 8.5 Z" />
      <path d="M9 2 L9 4.75 C9 5.302 9.448 5.75 10 5.75 L12.75 5.75" />
      <path d="M3.25 11 L12.75 11 L12.75 12.5 C12.75 13.328 12.078 14 11.25 14 L4.75 14 C3.922 14 3.25 13.328 3.25 12.5 L3.25 11 Z" />
    </>,
  );
}

// IconMCP: file-text
export function FileTextIcon(props: IconProps) {
  return renderIcon(
    props,
    <>
      <path d="M5.25 2 L9 2 L12.75 5.75 L12.75 12 C12.75 13.105 11.855 14 10.75 14 L5.25 14 C4.145 14 3.25 13.105 3.25 12 L3.25 4 C3.25 2.895 4.145 2 5.25 2 Z" />
      <path d="M9 2 L9 4.75 C9 5.302 9.448 5.75 10 5.75 L12.75 5.75" />
      <line x1="5.5" y1="5.75" x2="7" y2="5.75" />
      <line x1="5.5" y1="8.5" x2="10.5" y2="8.5" />
      <line x1="5.5" y1="11" x2="10.5" y2="11" />
    </>,
  );
}

// IconMCP: file-up
export function FileUploadIcon(props: IconProps) {
  return renderIcon(
    props,
    <>
      <path d="M6.5 14 L4.875 14 C3.978 14 3.25 13.272 3.25 12.375 L3.25 4 C3.25 2.895 4.145 2 5.25 2 L9 2 L12.75 5.75 L12.75 7" />
      <path d="M9 2 L9 4.75 C9 5.302 9.448 5.75 10 5.75 L12.75 5.75" />
      <line x1="11.75" y1="14" x2="11.75" y2="10.25" />
      <path d="M10 12 L11.75 10.25 L13.5 12" />
    </>,
  );
}

// IconMCP: files
export function FilesIcon(props: IconProps) {
  return renderIcon(
    props,
    <>
      <path d="M7.25 4.5 L10.25 4.5 L13.25 7.5 L13.25 12 C13.25 13.105 12.355 14 11.25 14 L7.25 14 C6.145 14 5.25 13.105 5.25 12 L5.25 6.5 C5.25 5.395 6.145 4.5 7.25 4.5 Z" />
      <path d="M10.25 4.5 L10.25 6.5 C10.25 7.052 10.698 7.5 11.25 7.5 L13.25 7.5" />
      <path d="M2.75 11.75 L2.75 4 C2.75 2.895 3.645 2 4.75 2 L9.25 2" />
    </>,
  );
}

// IconMCP: fingerprint
export function FingerprintIcon(props: IconProps) {
  return renderIcon(
    props,
    <>
      <path d="M2.36 10.55 A6 6 0 1 1 13.64 10.55" />
      <path d="M4.5 12.75 V8.5 A3.5 3.5 0 0 1 11.5 8.5 V9.75 C11.5 11.5 11 12.85 10.25 14" />
      <path d="M8 8.5 V10.5 C8 12 7.4 13.1 6.5 14" />
    </>,
  );
}

// IconMCP: folder
export function FolderIcon(props: IconProps) {
  return renderIcon(
    props,
    <path d="M4.25 3.25 L5.33 3.25 C5.914 3.25 6.469 3.505 6.849 3.948 L7.151 4.302 C7.531 4.745 8.086 5 8.67 5 L11.75 5 C12.855 5 13.75 5.895 13.75 7 L13.75 10.75 C13.75 11.855 12.855 12.75 11.75 12.75 L4.25 12.75 C3.145 12.75 2.25 11.855 2.25 10.75 L2.25 5.25 C2.25 4.145 3.145 3.25 4.25 3.25 Z" />,
  );
}

// IconMCP: folder-open
export function FolderOpenIcon(props: IconProps) {
  return renderIcon(
    props,
    <>
      <path d="M1.609 13.188 L2.129 5.121 C2.197 4.069 3.071 3.25 4.125 3.25 L5.33 3.25 C5.914 3.25 6.469 3.505 6.849 3.948 L7.151 4.302 C7.531 4.745 8.086 5 8.67 5 L11.25 5 C11.802 5 12.25 5.448 12.25 6 L12.25 7" />
      <path d="M5.183 7 L12.785 7 C13.489 7 13.973 7.709 13.716 8.364 L12.249 12.114 C12.099 12.498 11.729 12.75 11.317 12.75 L3.715 12.75 C3.011 12.75 2.527 12.041 2.784 11.386 L4.251 7.636 C4.401 7.252 4.771 7 5.183 7 Z" />
    </>,
  );
}

// IconMCP: folder-tree
export function FolderTreeIcon(props: IconProps) {
  return renderIcon(
    props,
    <>
      <path d="M8.5 2.25 L9.086 2.25 C9.351 2.25 9.605 2.355 9.793 2.543 L10.207 2.957 C10.395 3.145 10.649 3.25 10.914 3.25 L13 3.25 C13.552 3.25 14 3.698 14 4.25 L14 6 C14 6.552 13.552 7 13 7 L8.5 7 C7.948 7 7.5 6.552 7.5 6 L7.5 3.25 C7.5 2.698 7.948 2.25 8.5 2.25 Z" />
      <path d="M8.5 9.5 L9.086 9.5 C9.351 9.5 9.605 9.605 9.793 9.793 L10.207 10.207 C10.395 10.395 10.649 10.5 10.914 10.5 L13 10.5 C13.552 10.5 14 10.948 14 11.5 L14 13 C14 13.552 13.552 14 13 14 L8.5 14 C7.948 14 7.5 13.552 7.5 13 L7.5 10.5 C7.5 9.948 7.948 9.5 8.5 9.5 Z" />
      <path d="M3 1.75 L3 9.75 C3 10.855 3.895 11.75 5 11.75 L7.5 11.75" />
      <line x1="3" y1="4.75" x2="7.5" y2="4.75" />
    </>,
  );
}

// IconMCP: globe
export function GlobeIcon(props: IconProps) {
  return renderIcon(
    props,
    <>
      <circle cx="8" cy="8" r="6" />
      <line x1="2" y1="8" x2="14" y2="8" />
      <ellipse cx="8" cy="8" rx="2.5" ry="6" />
    </>,
  );
}

// IconMCP: hard-drive
export function HardDriveIcon(props: IconProps) {
  return renderIcon(
    props,
    <>
      <rect x="1.75" y="4" width="12.5" height="8" rx="2" />
      <line x1="4.5" y1="8" x2="7.5" y2="8" />
      <circle cx="11" cy="8" r="0.891" fill="currentColor" stroke="none" />
    </>,
  );
}

// IconMCP: headphones
export function HeadphonesIcon({ filled, ...props }: FillableIconProps) {
  return renderIcon(
    props,
    <>
      <path d="M2.25 10 L2.25 8 A5.75 5.75 0 0 1 13.75 8 L13.75 10" />
      <g fill={filled ? "currentColor" : "none"}>
        <rect x="2.25" y="9" width="3.25" height="4.75" rx="1" />
        <rect x="10.5" y="9" width="3.25" height="4.75" rx="1" />
      </g>
    </>,
  );
}

// IconMCP: history
export function HistoryIcon(props: IconProps) {
  return renderIcon(
    props,
    <>
      <path d="M2.25 8 A5.75 5.75 0 1 0 8 2.25 C6.4 2.25 4.9 2.9 3.75 4 L2.25 5.5" />
      <path d="M2.25 2.25 L2.25 5.5 L5.5 5.5" />
      <path d="M8 5.25 L8 8 L10 9.25" />
    </>,
  );
}

// IconMCP: home
export function HomeIcon({ filled, ...props }: FillableIconProps) {
  const shell =
    "M3.234 6.15 L6.734 3.286 C7.47 2.683 8.53 2.683 9.266 3.286 L12.766 6.15 C13.231 6.53 13.5 7.098 13.5 7.698 V11.5 C13.5 12.605 12.605 13.5 11.5 13.5";
  const base =
    "H4.5 C3.395 13.5 2.5 12.605 2.5 11.5 V7.698 C2.5 7.098 2.769 6.53 3.234 6.15 Z";
  return renderIcon(
    props,
    filled ? (
      <path
        d={`${shell} H9.75 V11.2 C9.75 10.537 9.213 10 8.55 10 H7.45 C6.787 10 6.25 10.537 6.25 11.2 V13.5 ${base}`}
        fill="currentColor"
      />
    ) : (
      <>
        <path d={`${shell} ${base}`} />
        <path d="M6.25 13.5 V11.2 C6.25 10.537 6.787 10 7.45 10 H8.55 C9.213 10 9.75 10.537 9.75 11.2 V13.5" />
      </>
    ),
  );
}

// IconMCP: inbox
export function InboxIcon(props: IconProps) {
  return renderIcon(
    props,
    <>
      <path d="M2.31 8.334 L4.011 3.658 C4.154 3.263 4.53 3 4.95 3 L11.05 3 C11.47 3 11.846 3.263 11.989 3.658 L13.69 8.334 C13.73 8.444 13.75 8.56 13.75 8.676 L13.75 12 C13.75 12.552 13.302 13 12.75 13 L3.25 13 C2.698 13 2.25 12.552 2.25 12 L2.25 8.676 C2.25 8.56 2.27 8.444 2.31 8.334 Z" />
      <path d="M2.25 8.5 L5.152 8.5 C5.367 8.5 5.566 8.615 5.673 8.802 L6.327 9.948 C6.434 10.135 6.633 10.25 6.848 10.25 L9.152 10.25 C9.367 10.25 9.566 10.135 9.673 9.948 L10.327 8.802 C10.434 8.615 10.633 8.5 10.848 8.5 L13.75 8.5" />
    </>,
  );
}

// IconMCP: info
export function InfoIcon(props: IconProps) {
  return renderIcon(
    props,
    <>
      <circle cx="8" cy="8" r="6" />
      <line x1="8" y1="7.25" x2="8" y2="11" />
      <circle cx="8" cy="4.85" r="0.891" fill="currentColor" stroke="none" />
    </>,
  );
}

// IconMCP: integration-plug
export function IntegrationPlugIcon(props: IconProps) {
  return renderIcon(
    props,
    <g transform="rotate(-45 8 8)">
      <line x1="1.75" y1="8" x2="3.25" y2="8" />
      <rect x="3.25" y="5.25" width="3.25" height="5.5" rx="1" />
      <line x1="6.5" y1="6.75" x2="7.875" y2="6.75" />
      <line x1="6.5" y1="9.25" x2="7.875" y2="9.25" />
      <rect x="9.5" y="5.25" width="3.25" height="5.5" rx="1" />
      <line x1="12.75" y1="8" x2="14.25" y2="8" />
    </g>,
  );
}

// IconMCP: keyboard
export function KeyboardIcon(props: IconProps) {
  return renderIcon(
    props,
    <>
      <rect x="1.75" y="3.5" width="12.5" height="9" rx="2" />
      <circle cx="4.5" cy="6.5" r="0.891" fill="currentColor" stroke="none" />
      <circle cx="6.85" cy="6.5" r="0.891" fill="currentColor" stroke="none" />
      <circle cx="9.15" cy="6.5" r="0.891" fill="currentColor" stroke="none" />
      <circle cx="11.5" cy="6.5" r="0.891" fill="currentColor" stroke="none" />
      <line x1="5.25" y1="9.5" x2="10.75" y2="9.5" />
    </>,
  );
}

// IconMCP: grid-2x2
export function LayoutGridIcon(props: IconProps) {
  return renderIcon(
    props,
    <>
      <rect x="2.25" y="2.75" width="11.5" height="10.5" rx="2" />
      <line x1="8" y1="2.75" x2="8" y2="13.25" />
      <line x1="2.25" y1="8" x2="13.75" y2="8" />
    </>,
  );
}

// IconMCP: library
export function LibraryIcon(props: IconProps) {
  return renderIcon(
    props,
    <>
      <line x1="2.75" y1="2.25" x2="2.75" y2="13.75" />
      <line x1="5.75" y1="2.25" x2="5.75" y2="13.75" />
      <path d="M8.769 3.276 L10.233 2.849 C10.657 2.725 11.1 2.968 11.225 3.392 L13.775 12.106 C13.899 12.531 13.656 12.975 13.231 13.099 L11.767 13.526 C11.343 13.65 10.9 13.407 10.775 12.983 L8.225 4.269 C8.101 3.844 8.344 3.4 8.769 3.276 Z" />
    </>,
  );
}

// IconMCP: list-filter
export function ListFilterIcon(props: IconProps) {
  return renderIcon(
    props,
    <>
      <circle cx="2.75" cy="2.75" r="0.891" fill="currentColor" stroke="none" />
      <circle cx="2.75" cy="6.25" r="0.891" fill="currentColor" stroke="none" />
      <circle cx="2.75" cy="9.75" r="0.891" fill="currentColor" stroke="none" />
      <line x1="6" y1="2.75" x2="13.25" y2="2.75" />
      <line x1="6" y1="6.25" x2="13.25" y2="6.25" />
      <line x1="6" y1="9.75" x2="7" y2="9.75" />
      <path d="M10.601 9.25 L12.649 9.25 C13.294 9.25 13.653 9.996 13.25 10.5 L12.425 11.531 C12.312 11.673 12.25 11.849 12.25 12.031 L12.25 13.521 C12.25 13.842 11.9 14.04 11.625 13.875 L11.388 13.733 C11.147 13.588 11 13.328 11 13.047 L11 12.031 C11 11.849 10.938 11.673 10.825 11.531 L10 10.5 C9.597 9.996 9.956 9.25 10.601 9.25 Z" />
    </>,
  );
}

// IconMCP: playlist
export function ListMusicIcon(props: IconProps) {
  return renderIcon(
    props,
    <>
      <line x1="2.25" y1="2.75" x2="13.75" y2="2.75" />
      <line x1="2.25" y1="6.25" x2="13.75" y2="6.25" />
      <line x1="2.25" y1="9.75" x2="6.75" y2="9.75" />
      <path d="M11.212 9.977 L12.607 10.814 C13.125 11.125 13.125 11.875 12.607 12.186 L11.212 13.023 C10.678 13.343 10 12.959 10 12.337 L10 10.663 C10 10.041 10.678 9.657 11.212 9.977 Z" />
    </>,
  );
}

// IconMCP: list-nested
export function ListTreeIcon(props: IconProps) {
  return renderIcon(
    props,
    <>
      <circle cx="2.75" cy="3.25" r="0.891" fill="currentColor" stroke="none" />
      <circle
        cx="6.25"
        cy="6.375"
        r="0.891"
        fill="currentColor"
        stroke="none"
      />
      <circle
        cx="6.25"
        cy="9.625"
        r="0.891"
        fill="currentColor"
        stroke="none"
      />
      <circle
        cx="2.75"
        cy="12.75"
        r="0.891"
        fill="currentColor"
        stroke="none"
      />
      <line x1="5.25" y1="3.25" x2="13.75" y2="3.25" />
      <line x1="8.75" y1="6.375" x2="13.75" y2="6.375" />
      <line x1="8.75" y1="9.625" x2="13.75" y2="9.625" />
      <line x1="5.25" y1="12.75" x2="13.75" y2="12.75" />
    </>,
  );
}

// IconMCP: loader-circle
export function LoaderCircleIcon(props: IconProps) {
  return renderIcon(props, <path d="M14 8 A6 6 0 1 1 8 2" />);
}

// IconMCP: loader
export function LoaderIcon(props: IconProps) {
  return renderIcon(
    props,
    <>
      <line x1="8" y1="4.75" x2="8" y2="2" />
      <line
        x1="10.29809703885628"
        y1="5.701902961143721"
        x2="12.242640687119286"
        y2="3.7573593128807152"
      />
      <line x1="11.25" y1="8" x2="14" y2="8" />
      <line
        x1="10.29809703885628"
        y1="10.29809703885628"
        x2="12.242640687119286"
        y2="12.242640687119284"
      />
      <line x1="8" y1="11.25" x2="8" y2="14" />
      <line
        x1="5.701902961143721"
        y1="10.29809703885628"
        x2="3.7573593128807152"
        y2="12.242640687119286"
      />
      <line x1="4.75" y1="8" x2="2" y2="8" />
      <line
        x1="5.70190296114372"
        y1="5.701902961143721"
        x2="3.7573593128807143"
        y2="3.7573593128807152"
      />
    </>,
  );
}

// IconMCP: locate-fixed
export function LocateFixedIcon(props: IconProps) {
  return renderIcon(
    props,
    <>
      <circle cx="8" cy="8" r="4.25" />
      <circle cx="8" cy="8" r="0.891" fill="currentColor" stroke="none" />
      <line x1="8" y1="1.75" x2="8" y2="3.75" />
      <line x1="8" y1="12.25" x2="8" y2="14.25" />
      <line x1="1.75" y1="8" x2="3.75" y2="8" />
      <line x1="12.25" y1="8" x2="14.25" y2="8" />
    </>,
  );
}

// IconMCP: message-question
export function MessageCircleQuestionIcon(props: IconProps) {
  return renderIcon(
    props,
    <>
      <path d={chatBubble} />
      <path d="M6.75 6 A1.25 1.25 0 1 1 8.5 7.15 C8.15 7.35 8 7.6 8 7.75" />
      <circle cx="8" cy="9.5" r="0.891" fill="currentColor" stroke="none" />
    </>,
  );
}

// IconMCP: message-plus
export function MessageSquarePlusIcon(props: IconProps) {
  return renderIcon(
    props,
    <>
      <path d={chatBubble} />
      <line x1="8" y1="5.5" x2="8" y2="9" />
      <line x1="6.25" y1="7.25" x2="9.75" y2="7.25" />
    </>,
  );
}

// IconMCP: messages
export function MessagesSquareIcon(props: IconProps) {
  return renderIcon(
    props,
    <>
      <path d="M4 2 L8 2 C9.105 2 10 2.895 10 4 L10 6.25 C10 7.355 9.105 8.25 8 8.25 L5 8.25 L2 10.75 L2 4 C2 2.895 2.895 2 4 2 Z" />
      <path d="M12 5.25 L12.875 5.25 C13.358 5.25 13.75 5.642 13.75 6.125 L13.75 10.75 C13.75 11.302 13.302 11.75 12.75 11.75 L11.75 11.75 L11.75 14 L9 11.75 L7 11.75 C6.724 11.75 6.5 11.526 6.5 11.25 L6.5 10.75" />
    </>,
  );
}

// IconMCP: minus
export function MinusIcon(props: IconProps) {
  return renderIcon(props, <line x1="2.75" y1="8" x2="13.25" y2="8" />);
}

// IconMCP: monitor
export function MonitorIcon(props: IconProps) {
  return renderIcon(
    props,
    <>
      <rect x="1.75" y="2.5" width="12.5" height="8.5" rx="2" />
      <line x1="8" y1="11" x2="8" y2="13.5" />
      <line x1="5.25" y1="13.5" x2="10.75" y2="13.5" />
    </>,
  );
}

// IconMCP: sidebar-left
export function PanelLeftIcon(props: IconProps) {
  return renderIcon(
    props,
    <>
      <rect x="2.25" y="2.75" width="11.5" height="10.5" rx="2" />
      <line x1="6" y1="2.75" x2="6" y2="13.25" />
    </>,
  );
}

// IconMCP: pause
export function PauseIcon(props: IconProps) {
  return renderIcon(
    props,
    <>
      <rect x="3.5" y="2.75" width="3" height="10.5" rx="0.8" />
      <rect x="9.5" y="2.75" width="3" height="10.5" rx="0.8" />
    </>,
  );
}

// IconMCP: pencil
export function PencilIcon(props: IconProps) {
  return renderIcon(
    props,
    <g transform="rotate(45 8 8)">
      <path d="M6.25 10.028 L6.25 2.25 L9.75 2.25 L9.75 10.25 L8.875 12.125 C8.528 12.868 7.472 12.868 7.125 12.125 L6.344 10.451 C6.282 10.319 6.25 10.174 6.25 10.028 Z" />
      <line x1="6.25" y1="4.75" x2="9.75" y2="4.75" />
      <line x1="6.25" y1="10.25" x2="9.75" y2="10.25" />
    </g>,
  );
}

// IconMCP: pen-line
export function PencilLineIcon(props: IconProps) {
  return renderIcon(
    props,
    <>
      <path d="M11.349 2.849 L12.151 3.651 C12.62 4.12 12.62 4.88 12.151 5.349 L6 11.5 L2.5 12.5 L3.5 9 L9.651 2.849 C10.12 2.38 10.88 2.38 11.349 2.849 Z" />
      <line x1="8.75" y1="3.75" x2="11.25" y2="6.25" />
      <line x1="8" y1="13.75" x2="13.75" y2="13.75" />
    </>,
  );
}

// IconMCP: play
export function PlayIcon(props: IconProps) {
  return renderIcon(
    props,
    <path d="M6.537 3.728 L11.924 7.156 C12.542 7.549 12.542 8.451 11.924 8.844 L6.537 12.272 C5.871 12.696 5 12.217 5 11.428 L5 4.572 C5 3.783 5.871 3.304 6.537 3.728 Z" />,
  );
}

// IconMCP: plus
export function PlusIcon(props: IconProps) {
  return renderIcon(
    props,
    <>
      <line x1="8" y1="2.75" x2="8" y2="13.25" />
      <line x1="2.75" y1="8" x2="13.25" y2="8" />
    </>,
  );
}

// IconMCP: quote
export function QuoteIcon(props: IconProps) {
  return renderIcon(
    props,
    <>
      <path d="M3.45 3.25 L5.55 3.25 C6.213 3.25 6.75 3.787 6.75 4.45 L6.75 7.75 L3.45 7.75 C2.787 7.75 2.25 7.213 2.25 6.55 L2.25 4.45 C2.25 3.787 2.787 3.25 3.45 3.25 Z" />
      <path d="M6.75 7.75 C6.75 10.25 5.25 12.25 2.75 12.75" />
      <path d="M10.45 3.25 L12.55 3.25 C13.213 3.25 13.75 3.787 13.75 4.45 L13.75 7.75 L10.45 7.75 C9.787 7.75 9.25 7.213 9.25 6.55 L9.25 4.45 C9.25 3.787 9.787 3.25 10.45 3.25 Z" />
      <path d="M13.75 7.75 C13.75 10.25 12.25 12.25 9.75 12.75" />
    </>,
  );
}

// IconMCP: reasoning
export function ReasoningIcon(props: IconProps) {
  return renderIcon(
    props,
    <>
      <ellipse cx="9" cy="6.5" rx="5" ry="4.5" />
      <circle cx="4.25" cy="12.5" r="1.25" />
      <path d="M9 4.25 C9.225 5.713 9.787 6.275 11.25 6.5 C9.787 6.725 9.225 7.287 9 8.75 C8.775 7.287 8.213 6.725 6.75 6.5 C8.213 6.275 8.775 5.713 9 4.25 Z" />
    </>,
  );
}

// IconMCP: refresh
export function RefreshCwIcon(props: IconProps) {
  return renderIcon(
    props,
    <>
      <path d="M13.75 8 A5.75 5.75 0 1 1 8 2.25 C9.6 2.25 11.1 2.9 12.25 4 L13.75 5.5" />
      <path d="M13.75 2.25 L13.75 5.5 L10.5 5.5" />
    </>,
  );
}

// IconMCP: rotate-ccw
export function RotateCcwIcon(props: IconProps) {
  return renderIcon(
    props,
    <>
      <path d="M7 3 A5.5 5.5 0 1 1 2.5 8.5" />
      <path d="M9.5 1.75 L7 3 L9.5 4.25" />
    </>,
  );
}

// IconMCP: rotate-cw
export function RotateCwIcon(props: IconProps) {
  return renderIcon(
    props,
    <>
      <path d="M12.75 9 A4.75 4.75 0 1 1 8.458 4.208" />
      <path d="M6.25 2 L8.5 4.25 L6.25 6.5" />
    </>,
  );
}

// IconMCP: rows-3
export function RowsIcon(props: IconProps) {
  return renderIcon(
    props,
    <>
      <rect x="2.25" y="2.75" width="11.5" height="10.5" rx="2" />
      <line x1="2.25" y1="6.25" x2="13.75" y2="6.25" />
      <line x1="2.25" y1="9.75" x2="13.75" y2="9.75" />
    </>,
  );
}

// IconMCP: ocr-scan
export function ScanTextIcon(props: IconProps) {
  return renderIcon(
    props,
    <>
      <path d="M2.25 5.25 L2.25 3.45 C2.25 2.787 2.787 2.25 3.45 2.25 L5.25 2.25" />
      <path d="M10.75 2.25 L12.55 2.25 C13.213 2.25 13.75 2.787 13.75 3.45 L13.75 5.25" />
      <path d="M13.75 10.75 L13.75 12.55 C13.75 13.213 13.213 13.75 12.55 13.75 L10.75 13.75" />
      <path d="M5.25 13.75 L3.45 13.75 C2.787 13.75 2.25 13.213 2.25 12.55 L2.25 10.75" />
      <line x1="5.5" y1="5.25" x2="10.5" y2="5.25" />
      <line x1="8" y1="5.25" x2="8" y2="10.75" />
    </>,
  );
}

// IconMCP: scissors
export function ScissorsIcon(props: IconProps) {
  return renderIcon(
    props,
    <>
      <circle cx="4.25" cy="4.25" r="2" />
      <circle cx="4.25" cy="11.75" r="2" />
      <line x1="13.75" y1="13.25" x2="5.7" y2="5.63" />
      <line x1="13.75" y1="2.75" x2="5.7" y2="10.37" />
    </>,
  );
}

// IconMCP: search
export function SearchIcon(props: IconProps) {
  return renderIcon(
    props,
    <>
      <circle cx="7" cy="7" r="4.75" />
      <line x1="10.375" y1="10.375" x2="13.75" y2="13.75" />
    </>,
  );
}

// IconMCP: settings
export function SettingsIcon({ filled, ...props }: FillableIconProps) {
  const outline =
    "M6.663 3.269 L6.631 2.646 C6.611 2.246 6.93 1.91 7.33 1.91 L8.67 1.91 C9.07 1.91 9.389 2.246 9.369 2.646 L9.337 3.269 C9.324 3.532 9.459 3.779 9.686 3.911 L10.698 4.495 C10.926 4.626 11.208 4.619 11.428 4.476 L11.953 4.137 C12.289 3.92 12.739 4.028 12.939 4.375 L13.609 5.535 C13.809 5.882 13.678 6.326 13.322 6.508 L12.766 6.793 C12.532 6.912 12.385 7.153 12.385 7.416 L12.385 8.584 C12.385 8.847 12.532 9.088 12.766 9.207 L13.322 9.492 C13.678 9.674 13.809 10.118 13.609 10.465 L12.939 11.625 C12.739 11.972 12.289 12.08 11.953 11.863 L11.428 11.524 C11.208 11.381 10.926 11.374 10.698 11.505 L9.686 12.089 C9.459 12.221 9.324 12.468 9.337 12.731 L9.369 13.354 C9.389 13.754 9.07 14.09 8.67 14.09 L7.33 14.09 C6.93 14.09 6.611 13.754 6.631 13.354 L6.663 12.731 C6.676 12.468 6.541 12.221 6.314 12.089 L5.302 11.505 C5.074 11.374 4.792 11.381 4.572 11.524 L4.047 11.863 C3.711 12.08 3.261 11.972 3.061 11.625 L2.391 10.465 C2.191 10.118 2.322 9.674 2.678 9.492 L3.234 9.207 C3.468 9.088 3.615 8.847 3.615 8.584 L3.615 7.416 C3.615 7.153 3.468 6.912 3.234 6.793 L2.678 6.508 C2.322 6.326 2.191 5.882 2.391 5.535 L3.061 4.375 C3.261 4.028 3.711 3.92 4.047 4.137 L4.572 4.476 C4.792 4.619 5.074 4.626 5.302 4.495 L6.314 3.911 C6.541 3.779 6.676 3.532 6.663 3.269 Z";
  return renderIcon(
    props,
    <>
      <path d={outline} />
      {filled ? (
        <path
          d={`${outline} M8 6 a2 2 0 1 1 0 4 a2 2 0 1 1 0 -4 Z`}
          fill="currentColor"
          fillRule="evenodd"
          stroke="none"
        />
      ) : (
        <circle cx="8" cy="8" r="2" />
      )}
    </>,
  );
}

// IconMCP: skip-back
export function SkipBackIcon(props: IconProps) {
  return renderIcon(
    props,
    <g transform="rotate(180 8 8)">
      <path d="M4.318 4.081 L8.806 7.177 C9.383 7.574 9.383 8.426 8.806 8.823 L4.318 11.919 C3.654 12.376 2.75 11.901 2.75 11.096 L2.75 4.904 C2.75 4.099 3.654 3.624 4.318 4.081 Z" />
      <line x1="13" y1="3" x2="13" y2="13" />
    </g>,
  );
}

// IconMCP: skip-forward
export function SkipForwardIcon(props: IconProps) {
  return renderIcon(
    props,
    <>
      <path d="M4.318 4.081 L8.806 7.177 C9.383 7.574 9.383 8.426 8.806 8.823 L4.318 11.919 C3.654 12.376 2.75 11.901 2.75 11.096 L2.75 4.904 C2.75 4.099 3.654 3.624 4.318 4.081 Z" />
      <line x1="13" y1="3" x2="13" y2="13" />
    </>,
  );
}

// IconMCP: sliders
export function SlidersHorizontalIcon(props: IconProps) {
  return renderIcon(
    props,
    <>
      <line x1="2.25" y1="4.75" x2="7.75" y2="4.75" />
      <circle cx="9.75" cy="4.75" r="2" />
      <line x1="11.75" y1="4.75" x2="13.75" y2="4.75" />
      <line x1="2.25" y1="11.25" x2="4.25" y2="11.25" />
      <circle cx="6.25" cy="11.25" r="2" />
      <line x1="8.25" y1="11.25" x2="13.75" y2="11.25" />
    </>,
  );
}

// IconMCP: checkbox-checked
export function SquareCheckIcon(props: IconProps) {
  return renderIcon(
    props,
    <>
      <rect x="3.25" y="3.25" width="9.5" height="9.5" rx="1" />
      <path d="M5.5 8.25 L7.25 10 L10.5 6.5" />
    </>,
  );
}

// IconMCP: square
export function SquareIcon(props: IconProps) {
  return renderIcon(
    props,
    <rect x="2.5" y="2.5" width="11" height="11" rx="2" />,
  );
}

// IconMCP: trash
export function TrashIcon(props: IconProps) {
  return renderIcon(
    props,
    <>
      <path d="M3.5 4.25 L4.105 11.907 C4.187 12.948 5.055 13.75 6.098 13.75 L9.902 13.75 C10.945 13.75 11.813 12.948 11.895 11.907 L12.5 4.25" />
      <line x1="2.25" y1="4.25" x2="13.75" y2="4.25" />
      <path d="M6 4.25 L6 3.25 C6 2.698 6.448 2.25 7 2.25 L9 2.25 C9.552 2.25 10 2.698 10 3.25 L10 4.25" />
      <line x1="6.75" y1="7" x2="6.75" y2="11" />
      <line x1="9.25" y1="7" x2="9.25" y2="11" />
    </>,
  );
}

// IconMCP: alert
export function TriangleAlertIcon(props: IconProps) {
  return renderIcon(
    props,
    <>
      <path d="M9.311 4.36 L13.012 11.022 C13.567 12.021 12.844 13.25 11.701 13.25 L4.299 13.25 C3.156 13.25 2.433 12.021 2.988 11.022 L6.689 4.36 C7.26 3.332 8.74 3.332 9.311 4.36 Z" />
      <line x1="8" y1="6.25" x2="8" y2="8.75" />
      <circle cx="8" cy="10.9" r="0.891" fill="currentColor" stroke="none" />
    </>,
  );
}

// IconMCP: undo
export function UndoIcon(props: IconProps) {
  return renderIcon(
    props,
    <>
      <path d="M2.75 6.5 H9.75 A3.5 3.5 0 0 1 9.75 13.5 H6.25" />
      <path d="M6 3.25 L2.75 6.5 L6 9.75" />
    </>,
  );
}

// IconMCP: plug-x
export function UnplugIcon(props: IconProps) {
  return renderIcon(
    props,
    <>
      <path d="M2.5 4.5 H9.5 V6.5 A3.5 3.5 0 0 1 2.5 6.5 Z" />
      <line x1="4.5" y1="1.75" x2="4.5" y2="4.5" />
      <line x1="7.5" y1="1.75" x2="7.5" y2="4.5" />
      <line x1="6" y1="10" x2="6" y2="12.75" />
      <line x1="10.25" y1="10.25" x2="13.25" y2="13.25" />
      <line x1="13.25" y1="10.25" x2="10.25" y2="13.25" />
    </>,
  );
}

// IconMCP: upload
export function UploadIcon(props: IconProps) {
  return renderIcon(
    props,
    <>
      <line x1="8" y1="9.25" x2="8" y2="2.25" />
      <path d="M4.75 5.5 L8 2.25 L11.25 5.5" />
      <path d="M2.5 10.5 L2.5 12 C2.5 12.828 3.172 13.5 4 13.5 L12 13.5 C12.828 13.5 13.5 12.828 13.5 12 L13.5 10.5" />
    </>,
  );
}

// IconMCP: user-check
export function UserRoundCheckIcon(props: IconProps) {
  return renderIcon(
    props,
    <>
      <circle cx="6" cy="5.25" r="2.5" />
      <path d="M1.75 13.5 C2.25 11.25 3.9 9.75 6 9.75 C8.1 9.75 9.75 11.25 10.25 13.5" />
      <path d="M10.25 6.25 L11.5 7.5 L14.25 4.75" />
    </>,
  );
}

// IconMCP: user-voice
export function UserVoiceIcon(props: IconProps) {
  return renderIcon(
    props,
    <>
      <circle cx="6" cy="5.25" r="2.5" />
      <path d="M1.75 13.5 C2.25 11.25 3.9 9.75 6 9.75 C8.1 9.75 9.75 11.25 10.25 13.5" />
      <path d="M9.75 2.5 A4.75 4.75 0 0 1 9.75 8" />
      <path d="M12.5 1.75 A7.5 7.5 0 0 1 12.5 8.75" />
    </>,
  );
}

// IconMCP: users
export function UsersIcon({ filled, ...props }: FillableIconProps) {
  return renderIcon(
    props,
    filled ? (
      <g fill="currentColor" stroke="none">
        <circle cx="6" cy="5.25" r="2.9" />
        <path d="M1.2 13.5 C1.6 10.9 3.55 9.1 6 9.1 C8.45 9.1 10.4 10.9 10.8 13.5 A.65 .65 0 0 1 10.15 14.15 H1.85 A.65 .65 0 0 1 1.2 13.5 Z M9.8 2.55 A2.75 2.75 0 1 1 9.8 7.95 A4.18 4.18 0 0 0 9.8 2.55 Z M10.35 9.45 C12.65 9.5 14.2 11.25 14.7 13.4 A.65 .65 0 0 1 14.06 14.15 H12.02 C12.15 12.5 11.35 10.65 10.35 9.45 Z" />
      </g>
    ) : (
      <>
        <circle cx="6" cy="5.25" r="2.5" />
        <path d="M1.75 13.5 C2.25 11.25 3.9 9.75 6 9.75 C8.1 9.75 9.75 11.25 10.25 13.5" />
        <path d="M10.25 2.85 A2.5 2.5 0 0 1 10.25 7.65" />
        <path d="M11.75 10 C12.9 10.5 13.7 11.8 14 13.5" />
      </>
    ),
  );
}

// IconMCP: user-group
export function UsersRoundIcon(props: IconProps) {
  return renderIcon(
    props,
    <>
      <circle cx="8" cy="5.5" r="2" />
      <path d="M4.5 13.5 C4.9 11.5 6.3 10 8 10 C9.7 10 11.1 11.5 11.5 13.5" />
      <path d="M4.25 3.75 A2 2 0 0 0 4.25 7.75" />
      <path d="M11.75 3.75 A2 2 0 0 1 11.75 7.75" />
      <path d="M3.75 10 C2.75 10.5 2.1 11.75 1.75 13.25" />
      <path d="M12.25 10 C13.25 10.5 13.9 11.75 14.25 13.25" />
    </>,
  );
}

// IconMCP: volume
export function VolumeIcon(props: IconProps) {
  return renderIcon(
    props,
    <>
      <path d="M3.05 6 L4.75 6 L6.657 4.239 C7.17 3.766 8 4.13 8 4.827 L8 11.173 C8 11.87 7.17 12.234 6.657 11.761 L4.75 10 L3.05 10 C2.608 10 2.25 9.642 2.25 9.2 L2.25 6.8 C2.25 6.358 2.608 6 3.05 6 Z" />
      <path d="M10.5 5.75 A3.25 3.25 0 0 1 10.5 10.25" />
      <path d="M12.25 3.75 A6 6 0 0 1 12.25 12.25" />
    </>,
  );
}

// IconMCP: volume-off
export function VolumeOffIcon(props: IconProps) {
  return renderIcon(
    props,
    <>
      <path d="M3.05 6 L4.75 6 L6.657 4.239 C7.17 3.766 8 4.13 8 4.827 L8 11.173 C8 11.87 7.17 12.234 6.657 11.761 L4.75 10 L3.05 10 C2.608 10 2.25 9.642 2.25 9.2 L2.25 6.8 C2.25 6.358 2.608 6 3.05 6 Z" />
      <line x1="10.5" y1="6.25" x2="14" y2="9.75" />
      <line x1="14" y1="6.25" x2="10.5" y2="9.75" />
    </>,
  );
}

// IconMCP: window-restore
export function WindowRestoreIcon(props: IconProps) {
  return renderIcon(
    props,
    <>
      <rect x="2.25" y="5.25" width="8.5" height="8.5" rx="0" />
      <line x1="2.25" y1="8" x2="10.75" y2="8" />
      <path d="M5.25 3.5 L5.25 2.25 L13.75 2.25 L13.75 10.75 L12.5 10.75" />
    </>,
  );
}

// IconMCP: wrench
export function WrenchIcon(props: IconProps) {
  return renderIcon(
    props,
    <path d="M8.63 9.13 A3.75 3.75 0 0 0 13.7 4.28 L11.42 6.56 L9.44 4.58 L11.72 2.3 A3.75 3.75 0 0 0 6.87 7.37 L2.83 11.41 A1.25 1.25 0 0 0 4.59 13.17 Z" />,
  );
}

// IconMCP: close
export function XIcon(props: IconProps) {
  return renderIcon(
    props,
    <>
      <line x1="3.75" y1="3.75" x2="12.25" y2="12.25" />
      <line x1="12.25" y1="3.75" x2="3.75" y2="12.25" />
    </>,
  );
}

// IconMCP: grip-vertical
export function GripVerticalIcon(props: IconProps) {
  return renderIcon(
    props,
    <>
      <circle cx="6" cy="3.75" r="0.7" fill="currentColor" />
      <circle cx="10" cy="3.75" r="0.7" fill="currentColor" />
      <circle cx="6" cy="8" r="0.7" fill="currentColor" />
      <circle cx="10" cy="8" r="0.7" fill="currentColor" />
      <circle cx="6" cy="12.25" r="0.7" fill="currentColor" />
      <circle cx="10" cy="12.25" r="0.7" fill="currentColor" />
    </>,
  );
}

// IconMCP: thumbs-up
export function ThumbsUpIcon(props: IconProps) {
  return renderIcon(
    props,
    <>
      <path d="M9.42 5.23 L9.375 5.2 L9.375 3.84 L9.37 3.59 L9.28 3.24 L9.125 2.9 L8.99 2.71 L8.82 2.52 L8.65 2.37 L8.43 2.23 L8.15 2.1 L7.88 2.03 L7.58 2.09 L7.47 2.17 L7.4 2.28 L5.27 6.54 L5.25 6.65 L5.25 12.18 L5.3 12.39 L5.38 12.5 L5.47 12.56 L5.67 12.625 L12.42 12.625 L12.66 12.57 L12.89 12.47 L13.07 12.31 L13.2 12.12 L13.27 11.96 L13.3 11.81 L13.99 6.25 L13.98 5.97 L13.89 5.72 L13.76 5.53 L13.61 5.4 L13.4 5.29 L13.18 5.25 L9.42 5.25 Z" />
      <path d="M5.23 7.08 L5.2 6.9 L5.1 6.75 L4.92 6.64 L4.77 6.625 L2.39 6.625 L2.22 6.68 L2.1 6.78 L2.03 6.92 L2 7.08 L2 12.15 L2.02 12.29 L2.08 12.41 L2.22 12.55 L2.33 12.6 L2.44 12.625 L4.79 12.625 L4.97 12.57 L5.1 12.48 L5.2 12.33 L5.23 12.15" />
    </>,
  );
}

// IconMCP: thumbs-down
export function ThumbsDownIcon(props: IconProps) {
  return renderIcon(
    props,
    <>
      <path d="M9.38 10.8 L9.42 10.75 L13.17 10.75 L13.38 10.72 L13.58 10.62 L13.75 10.48 L13.89 10.28 L13.98 10.04 L14 9.77 L13.3 4.19 L13.27 4.04 L13.2 3.88 L13.07 3.69 L12.89 3.53 L12.66 3.43 L12.42 3.375 L5.67 3.375 L5.47 3.44 L5.38 3.5 L5.3 3.61 L5.25 3.71 L5.25 9.35 L5.27 9.46 L7.4 13.72 L7.47 13.83 L7.58 13.91 L7.73 13.97 L8.15 13.9 L8.43 13.77 L8.65 13.63 L8.82 13.48 L8.99 13.29 L9.125 13.1 L9.29 12.73 L9.375 12.35 L9.375 10.8 Z" />
      <path d="M5.23 3.85 L5.2 3.67 L5.1 3.52 L4.97 3.43 L4.79 3.375 L2.37 3.375 L2.22 3.45 L2.1 3.55 L2.03 3.69 L2 3.85 L2 8.92 L2.02 9.06 L2.08 9.18 L2.22 9.32 L2.33 9.37 L2.44 9.375 L4.79 9.375 L4.97 9.34 L5.1 9.25 L5.2 9.1 L5.23 8.92" />
    </>,
  );
}

// IconMCP: arrow-up-to-line（上游的 rotate(-90) 已折算为坐标）
export function ArrowUpToLineIcon(props: IconProps) {
  return renderIcon(
    props,
    <>
      <line x1="8" y1="13.5" x2="8" y2="5.5" />
      <path d="M4.25 9.25 L8 5.5 L11.75 9.25" />
      <line x1="3" y1="2.5" x2="13" y2="2.5" />
    </>,
  );
}

// IconMCP: gpu-card
export function GpuCardIcon(props: IconProps) {
  return renderIcon(
    props,
    <>
      <line x1="1.75" y1="2.5" x2="1.75" y2="13.5" />
      <rect x="4" y="3.25" width="10.25" height="7.5" rx="2" />
      <circle cx="9.125" cy="7" r="2.25" />
      <line x1="6.5" y1="13" x2="11.75" y2="13" />
    </>,
  );
}

// IconMCP: sparkles
export function SparklesIcon(props: IconProps) {
  return renderIcon(
    props,
    <>
      <path d="M7 4 C7.5 7.25 8.75 8.5 12 9 C8.75 9.5 7.5 10.75 7 14 C6.5 10.75 5.25 9.5 2 9 C5.25 8.5 6.5 7.25 7 4 Z" />
      <path d="M12 1.75 C12.225 3.212 12.787 3.775 14.25 4 C12.787 4.225 12.225 4.787 12 6.25 C11.775 4.787 11.213 4.225 9.75 4 C11.213 3.775 11.775 3.212 12 1.75 Z" />
    </>,
  );
}

// IconMCP: stop-circle
export function StopCircleIcon(props: IconProps) {
  return renderIcon(
    props,
    <>
      <circle cx="8" cy="8" r="6" />
      <rect x="5.5" y="5.5" width="5" height="5" rx="0.8" />
    </>,
  );
}
