import { useRef, type KeyboardEvent, type ReactNode } from "react";
import { track } from "../stats";
import release from "../release.json";
import { useDownloadDevice } from "./download-device";
import { installer, platforms, type Platform } from "../downloads";
import { useEffectsEnabled } from "./motion";
import SpecularButton from "./react-bits/SpecularButton";
import "./downloads.css";

type Location = "header" | "hero" | "closing" | "guide";
function DownloadIcon({ os }: { os?: Platform }) {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      {os === "mac" ? (
        <path d="M17.1 1c.1 1.4-.5 2.8-1.4 3.8-.9 1-2.2 1.7-3.6 1.6-.2-1.4.5-2.8 1.4-3.8C14.4 1.7 16 .9 17.1 1ZM21 16.8c-.4 1.3-1 2.4-1.8 3.6-.9 1.3-1.9 2.6-3.4 2.6-1.3 0-2-1-3.8-1s-2.6 1-3.9 1c-1.4 0-2.5-1.4-3.4-2.7C2.1 16.6 1 10.8 4 8c1-1 2.4-1.6 3.9-1.6 1.6 0 3 1 4 1 1 0 2.8-1.2 4.5-1.1 1.8.1 3.3.8 4.3 2.2-3.5 2-3.5 6.6.3 8.3Z" />
      ) : os === "win" ? (
        <path d="M2 2h9.2v9.2H2zm10.8 0H22v9.2h-9.2zM2 12.8h9.2V22H2zm10.8 0H22V22h-9.2z" />
      ) : os === "linux" ? (
        <g
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <rect x="2" y="4" width="20" height="16" rx="3" />
          <path d="m6 9 3 3-3 3m6 0h5" />
        </g>
      ) : (
        <path
          d="M12 3v12m-5-5 5 5 5-5M4 15v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      )}
    </svg>
  );
}

function Surface({ featured, children }: { featured?: boolean; children: ReactNode }) {
  const animated = useEffectsEnabled();
  return (
    <SpecularButton
      animated={animated}
      className="download-control"
      radius={10}
      lineColor="#ebffff"
      baseColor="#72bdb9"
      intensity={1.15}
      idleIntensity={featured ? 0.84 : 0.56}
      glow={featured ? 1.25 : 0.94}
      thickness={1.35}
      shineSize={16}
      shineFade={52}
      proximity={135}
    >
      {children}
    </SpecularButton>
  );
}

export default function DownloadPicker({ en, location }: { en: boolean; location: Location }) {
  const detected = useDownloadDevice();
  const device = detected && "showPopover" in HTMLElement.prototype ? detected : undefined;
  const menu = useRef<HTMLDivElement>(null);
  const id = "downloads-" + location;
  const details = import.meta.env.BASE_URL + (en ? "en/" : "") + "download/";
  const { os, recommended: primary } = device ?? {};
  const system = os && installer(os).system;
  const compact = location === "header";
  const label = system
    ? en
      ? "Download for " + system
      : "下载 " + system + " 版"
    : en
      ? "Get TaleTwill"
      : "下载 TaleTwill";
  const options = en ? "Download options" : "选择下载版本";
  const download = en ? "Download" : "下载";
  const name = (
    <>
      <span>{compact ? download : label}</span>
      {location === "hero" && <span className="narrow-download">{download}</span>}
    </>
  );
  const order = [...platforms].sort((a, b) => Number(b === os) - Number(a === os));

  function navigate(event: KeyboardEvent<HTMLDivElement>) {
    if (!menu.current || !["ArrowDown", "ArrowUp"].includes(event.key)) return;
    event.preventDefault();
    if (!menu.current.matches(":popover-open")) {
      event.currentTarget.querySelector("button")?.click();
    }
    const links = Array.from(menu.current.querySelectorAll("a"));
    const i = links.findIndex((link) => link === document.activeElement);
    const step = event.key === "ArrowDown" ? 1 : -1;
    const start = i === -1 && step === -1 ? 0 : i;
    links.at((start + step) % links.length)?.focus();
  }

  return (
    <div
      className="download-picker"
      data-entry={location}
      data-primary={primary ?? "none"}
      onKeyDown={navigate}
      onBlur={(event) => {
        if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget))
          menu.current?.hidePopover();
      }}
    >
      <Surface featured={location === "hero"}>
        {(!device || primary) && (
          <a
            className="button download-link"
            href={primary ? installer(primary).url : details}
            data-platform={primary}
            aria-label={label}
          >
            <DownloadIcon os={primary} />
            {name}
          </a>
        )}
        {device && (
          <button
            type="button"
            className={primary ? "download-toggle" : "button download-link download-choose"}
            popoverTarget={id}
            aria-controls={id}
            aria-label={primary || compact ? options : label}
          >
            {primary ? (
              <span className="compact-download">
                <DownloadIcon />
              </span>
            ) : (
              <>
                <DownloadIcon os={os} />
                {name}
              </>
            )}
            <svg
              className="download-chevron"
              viewBox="0 0 16 16"
              width="16"
              height="16"
              fill="none"
              aria-hidden="true"
            >
              <path
                d="m4 6 4 4 4-4"
                stroke="currentColor"
                strokeWidth="1.6"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </button>
        )}
      </Surface>
      {device && (
        <div
          ref={menu}
          id={id}
          className="download-options"
          popover="auto"
          onToggle={(event) => {
            if (event.currentTarget.matches(":popover-open"))
              track("download_menu_opened", { entry: location, recommended: primary ?? "none" });
          }}
          role="group"
          aria-label={options}
        >
          <div className="download-version">
            <span>TaleTwill</span> {release.tag}
          </div>
          {order.map((key) => {
            const asset = installer(key);
            return (
              <a
                key={key}
                href={asset.url}
                data-platform={key}
                className="installer"
                onClick={() => menu.current?.hidePopover()}
              >
                <DownloadIcon os={key} />
                <span>
                  <strong>
                    {asset.system}
                    {key === primary && (
                      <span className="recommendation">{en ? "Recommended" : "推荐"}</span>
                    )}
                  </strong>
                  <small>
                    {asset.chip} · {asset.format} · {asset.mb} MiB
                  </small>
                </span>
                <DownloadIcon />
              </a>
            );
          })}
          <a className="download-help" href={details} onClick={() => menu.current?.hidePopover()}>
            {en ? "Installation notes and checksums" : "安装说明与校验值"}
            <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
              <path
                d="M2 8h11m-5-5 5 5-5 5"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </a>
        </div>
      )}
    </div>
  );
}

export function PackageLink({ en, platform }: { en: boolean; platform: Platform }) {
  const device = useDownloadDevice();
  const asset = installer(platform);
  return (
    <Surface>
      <a
        className="button download-link"
        href={asset.url}
        data-platform={platform}
        data-primary={device?.recommended ?? "none"}
        data-recommended={device?.recommended === platform || undefined}
      >
        <DownloadIcon />
        <span>
          {en ? "Download" : "下载"} {asset.format} ({asset.mb} MiB)
        </span>
      </a>
    </Surface>
  );
}
