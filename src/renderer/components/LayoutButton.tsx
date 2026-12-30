import { tr } from "../../shared/i18n";
import { layoutBadge, layoutName, type LayoutState } from "../../shared/layout";
import { Icon } from "./Icon";

export function LayoutButton({ layout, onClick }: { layout: LayoutState; onClick: () => void }) {
  const zh = layoutBadge(layout, true), en = layoutBadge(layout, false);
  return <button className="layout-button" onClick={onClick}
    title={tr(`${layoutName(layout, true)}。点击切换，也可以说“并排”“对调”或“只看屏幕”。`,
      `${layoutName(layout, false)}. Click to change or say “side by side”, “swap” or “screen only”.`)}>
    <Icon name={en.icon} size={16} />{tr(zh.label, en.label)}
  </button>;
}
