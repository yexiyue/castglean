# 组件内变体覆盖基础样式需提升选择器特异性

日期：2026-11-14。适用：React 19 + Tailwind v4 + `cn()`（当时写作「clsx 封装，无 tailwind-merge」，这个前提有误，2026-12-08 更正见文末）。

## 问题

给共享组件加变体（如 `Card variant="section"`）时，在 `cn(base, variantClass)` 里用同名工具类覆盖基础类（如 `rounded-none` 覆盖 `rounded-surface`、`bg-transparent` 覆盖 `bg-card`）不可靠：`cn` 不做 tailwind-merge，两个类同时进入 class 属性，最终由 Tailwind 生成的 CSS 源顺序决定胜负。实测 `bg-transparent` 恰好胜出而 `rounded-none` 落败（圆角保持 12px），同一处代码一半生效一半失效。

## 修复

变体类统一挂到组件已有的 `data-*` 属性上，用 Tailwind 的属性变体提升特异性（0,2,0 > 单类 0,1,0），与 CSS 源顺序无关：

```tsx
data-variant={variant}
// className：
variant === "section" &&
  "data-[variant=section]:rounded-none data-[variant=section]:border-x-0 …"
```

设置页原先用容器级 `[&_[data-slot=card]]:` 任意变体链压制卡片样式，特异性同样靠后代选择器取胜；但那是对组件的体外改造（biome `noTailwindRestyledComponents` 也会拦业务侧同类写法），已由一等变体替代（`src/components/ui/card.tsx`，2026-11-14）。

## 边界

- `has-data-*` / `[&_…]` 等带修饰的类不与基础类冲突，无需处理。
- 给变量组件（如 `category.icon`）传 `className` 会触发 lint；需要按实例着色时用 `display:contents` 的透明 span 包一层，让颜色继承进去（settings-panel 分类图标弱色）。
- 浏览器与真实桌面验证均通过；其他平台无差异（纯 CSS 行为）。

## 2026-12-08 更正

前提有误，结论保留。项目用的是 `cn` 包（`src/lib/utils.ts` 直接转出，`package.json` 自 2026-11-04 起就是 `^0.5.1`），它自称是「clsx + tailwind-merge」的替代，实测同组的标准工具类会合并，后者生效：

```js
cn("px-4 py-2", "px-6", "hover:bg-accent", "hover:bg-muted"); // "py-2 px-6 hover:bg-muted"
cn("text-sm text-muted-foreground", "text-destructive");      // "text-sm text-destructive"
cn("bg-card", "bg-transparent");                              // "bg-transparent"
cn("rounded-lg", "rounded-none");                             // "rounded-none"
cn("rounded-surface", "rounded-none");                        // "rounded-surface rounded-none"，两个都保留
```

所以当时「`bg-transparent` 生效、`rounded-none` 落败」不是因为没有合并：`bg-card` 与 `bg-transparent` 是标准类，合并后只剩后者；`rounded-surface` 是自定义命名的工具类，合并器认不出它和 `rounded-none` 属于同一组，两个类都留在 class 属性里，才由 CSS 源顺序决定。

仍然适用的规则：用标准工具类覆盖标准工具类，可以直接写在 `className`。要覆盖 `rounded-surface` 这类自定义命名，或拿不准两个类是否同组时，仍按上文把变体类挂到 `data-*` 属性上提升特异性。
