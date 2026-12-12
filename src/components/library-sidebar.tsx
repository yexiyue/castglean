import { useLingui } from "@lingui/react/macro";
import { Link } from "@tanstack/react-router";
import {
  RailFooter,
  RailHomeLink,
  RailItem,
} from "@/components/app-header-actions";
import { AiModelIcon, AudioLinesIcon } from "@/components/icons";

type NavId = "projects" | "voices" | "models";

export function LibrarySidebar({ active }: { active?: NavId }) {
  const { t } = useLingui();
  const nav = [
    {
      id: "voices",
      to: "/voices",
      label: t({ comment: "共享音色库导航", message: "音色中心" }),
      icon: AudioLinesIcon,
    },
    {
      id: "models",
      to: "/models",
      label: t({ comment: "共享模型资源导航", message: "模型中心" }),
      icon: AiModelIcon,
    },
  ] as const;
  return (
    <aside
      data-slot="library-sidebar"
      className="flex w-14 shrink-0 flex-col items-center bg-sidebar"
    >
      <nav
        aria-label={t({ comment: "应用级目的地导航", message: "应用导航" })}
        className="flex flex-col items-center"
      >
        <div className="flex h-(--app-header-height) shrink-0 items-center justify-center">
          <RailHomeLink />
        </div>
        <div className="flex flex-col items-center gap-1 px-2 pt-3">
          {nav.map((item) => (
            <RailItem
              active={active === item.id}
              key={item.id}
              icon={item.icon}
              label={item.label}
              render={<Link to={item.to} />}
            />
          ))}
        </div>
      </nav>
      <RailFooter />
    </aside>
  );
}
