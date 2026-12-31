import { Trans, useLingui } from "@lingui/react/macro";
import { useEffect, useState } from "react";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";

export function SupportPicture({
  picture,
  index,
  thumbnail = false,
}: {
  picture: File | string;
  index: number;
  thumbnail?: boolean;
}) {
  const { t } = useLingui();
  const [local, setLocal] = useState<string>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (typeof picture === "string") return;
    const url = URL.createObjectURL(picture);
    setLocal(url);
    return () => URL.revokeObjectURL(url);
  }, [picture]);
  const src = typeof picture === "string" ? picture : local;
  const title = t`预览图片 ${index}`;
  if (failed)
    return (
      <span className="text-xs text-muted-foreground">
        <Trans>图片无法加载</Trans>
      </span>
    );
  return (
    <Dialog>
      <DialogTrigger
        aria-label={title}
        className={
          thumbnail
            ? "block size-14 cursor-zoom-in overflow-hidden rounded-md border bg-muted"
            : "block max-w-[88%] cursor-zoom-in overflow-hidden rounded-md border bg-muted"
        }
      >
        <img
          src={src}
          referrerPolicy="no-referrer"
          alt=""
          onError={() => setFailed(true)}
          className={
            thumbnail
              ? "size-full object-contain"
              : "max-h-44 max-w-full object-contain"
          }
        />
      </DialogTrigger>
      <DialogContent className="sm:max-w-[min(90vw,72rem)]">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
        </DialogHeader>
        <img
          src={src}
          alt={title}
          referrerPolicy="no-referrer"
          className="min-h-0 object-contain"
        />
      </DialogContent>
    </Dialog>
  );
}
