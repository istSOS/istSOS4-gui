'use client'

import QcExplanation from '@/features/qc/components/QcExplanation'
import type { ReactNode } from 'react'

export default function InfoHint({
  title,
  children,
}: {
  title: string
  children: ReactNode
}) {
  return (
    <QcExplanation
      icon
      title={title}
      content={
        <div className="whitespace-pre-line leading-relaxed">{children}</div>
      }
    >
      {null}
    </QcExplanation>
  )
}
