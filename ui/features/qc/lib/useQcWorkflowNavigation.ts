'use client'

import { useLayoutEffect, useRef } from 'react'

export function useQcWorkflowNavigation(step: number) {
  const mainRef = useRef<HTMLElement>(null)
  const footerRef = useRef<HTMLElement>(null)
  const previousStep = useRef(step)

  useLayoutEffect(() => {
    const main = mainRef.current
    const footer = footerRef.current
    if (!main || !footer) return

    const measure = () => {
      main.style.setProperty(
        '--qc-navigation-height',
        `${footer.getBoundingClientRect().height}px`
      )
    }
    const resize = new ResizeObserver(measure)
    resize.observe(footer)
    measure()
    return () => resize.disconnect()
  }, [])

  useLayoutEffect(() => {
    if (previousStep.current !== step) {
      previousStep.current = step
      window.scrollTo({ top: 0, behavior: 'instant' })
    }
  }, [step])

  return { mainRef, footerRef }
}
