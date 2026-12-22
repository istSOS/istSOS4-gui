export function hoverTooltipTool(
  enabled: boolean,
  title: string,
  onToggle: () => void,
  activeColor = '#008374'
) {
  return {
    show: true,
    title,
    icon:
      'path://M2 12C6 4 18 4 22 12C18 20 6 20 2 12Z' +
      (enabled ? 'M15 12A3 3 0 1 1 9 12A3 3 0 1 1 15 12' : 'M3 3L21 21'),
    iconStyle: { borderColor: enabled ? activeColor : '#9ca3af' },
    emphasis: { iconStyle: { borderColor: activeColor } },
    onclick: onToggle,
  }
}

export function resetZoomTool(
  title: string,
  onReset: () => void,
  activeColor = '#008374'
) {
  return {
    show: true,
    title,
    icon: 'path://M4 10a8 8 0 1 1 1 8M4 4v6h6',
    iconStyle: { borderColor: activeColor },
    onclick: onReset,
  }
}

type ToolboxIcon = {
  __title?: string
  getBoundingRect(): {
    clone(): {
      applyTransform(matrix: unknown): void
      x: number
      y: number
      width: number
      height: number
    }
  }
  getComputedTransform(): unknown
}

type HoverHandler = (event: { target?: ToolboxIcon }) => void

/** Toolbox titles as the app's hover chip (white, hairline border, soft
 * shadow) above the icon, instead of ECharts' plain text; pair it with
 * `showTitle: false`. Returns the cleanup. */
export function attachToolboxTooltip(chart: {
  getDom(): HTMLElement | null
  getZr(): {
    on(event: string, handler: HoverHandler): void
    off(event: string, handler: HoverHandler): void
  }
}) {
  const dom = chart.getDom()
  if (!dom) return () => {}
  if (getComputedStyle(dom).position === 'static')
    dom.style.position = 'relative'
  const tip = document.createElement('div')
  tip.className =
    'pointer-events-none absolute z-50 hidden -translate-y-full whitespace-nowrap rounded-lg border border-default-200 bg-content1 px-2 py-1 text-[11px] text-default-700 shadow-[0_6px_20px_rgba(15,23,42,0.10)]'
  dom.appendChild(tip)
  // ToolboxView tags each icon path with its title as `__title`.
  const over: HoverHandler = ({ target }) => {
    if (!target?.__title) return
    const rect = target.getBoundingRect().clone()
    rect.applyTransform(target.getComputedTransform())
    tip.textContent = target.__title
    // Right-aligned above the icon: the toolbox sits at the chart's right edge.
    tip.style.right = `${dom.clientWidth - rect.x - rect.width}px`
    tip.style.top = `${rect.y - 6}px`
    tip.classList.remove('hidden')
  }
  const out: HoverHandler = () => tip.classList.add('hidden')
  const zr = chart.getZr()
  zr.on('mouseover', over)
  zr.on('mouseout', out)
  return () => {
    zr.off('mouseover', over)
    zr.off('mouseout', out)
    tip.remove()
  }
}
