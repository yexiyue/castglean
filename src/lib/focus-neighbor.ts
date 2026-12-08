const FOCUSABLE =
  "a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex='-1'])";
// 弹窗与提示挂在页面末尾的传送门里，不属于对象在页面里的邻居。
const TRANSIENT =
  "[data-slot='alert-dialog-content'],[data-slot='dialog-content'],[data-slot='toast'],[data-base-ui-focus-guard]";
const CLOSING =
  "[data-slot='alert-dialog-content'],[data-slot='dialog-content']";

/**
 * 对象即将从视图里移除时，记下触发它的控件在页面焦点顺序里的位置。
 * 返回的函数在移除成功后调用：等关闭中的弹窗收尾，若焦点被丢回页面根部，
 * 就交给排在它之后最近的仍在页面里的控件，没有则取之前最近的。
 */
export function focusNeighborAfterRemoval(
  origin: HTMLElement | null,
  preferredSelector?: string,
): () => void {
  if (typeof document === "undefined" || !origin) return () => {};
  const order = [...document.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(
    (element) =>
      element.tabIndex >= 0 &&
      !element.closest(TRANSIENT) &&
      element.getClientRects().length > 0,
  );
  const index = order.indexOf(origin);
  if (index < 0) return () => {};
  const neighbors = [
    ...order.slice(index + 1),
    ...order.slice(0, index).reverse(),
  ];
  return () => {
    const started = performance.now();
    const settle = () => {
      if (document.querySelector(CLOSING)) {
        if (performance.now() - started < 3000) requestAnimationFrame(settle);
        return;
      }
      // 焦点已有去处（例如列表把焦点交给了搜索框）时不干预。
      if (document.activeElement && document.activeElement !== document.body)
        return;
      const available = neighbors.filter(
        (element) =>
          element.isConnected &&
          element.tabIndex >= 0 &&
          !element.matches(":disabled") &&
          !element.closest("[inert]") &&
          element.getClientRects().length > 0,
      );
      const preferred = preferredSelector
        ? available.find((element) => element.matches(preferredSelector))
        : undefined;
      (preferred ?? available[0])?.focus();
    };
    requestAnimationFrame(settle);
  };
}
