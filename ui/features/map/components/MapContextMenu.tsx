'use client'

// Copyright 2026 SUPSI
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     https://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.
import { Card } from '@heroui/card'
import { type ReactNode, useLayoutEffect, useRef } from 'react'
import { useTranslation } from 'react-i18next'

import {
  CrosshairIcon,
  ImportFileIcon,
  LocationIcon,
  ZoomInIcon,
  ZoomOutIcon,
} from '@/components/icons'

import { useAuth } from '@/context/AuthContext'

type Props = {
  x: number
  y: number
  onCenterHere: () => void
  onCreateThing: () => void
  onImportFromFile: () => void
  onZoomIn: () => void
  onZoomOut: () => void
}

function MenuRow({
  icon,
  label,
  onClick,
  disabled,
  title,
}: {
  icon: ReactNode
  label: string
  onClick: () => void
  disabled?: boolean
  title?: string
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      title={title}
      className="flex w-full items-center gap-3 rounded-md px-3 py-1.5 text-left text-[15px] text-default-700 enabled:cursor-pointer enabled:hover:bg-black/5 disabled:cursor-not-allowed disabled:opacity-40"
    >
      <span className="flex h-5 w-5 items-center justify-center text-default-800">
        {icon}
      </span>
      <span>{label}</span>
    </button>
  )
}

export default function MapContextMenu({
  x,
  y,
  onCenterHere,
  onCreateThing,
  onImportFromFile,
  onZoomIn,
  onZoomOut,
}: Props) {
  const { t } = useTranslation()
  const { canWrite } = useAuth()
  const menuRef = useRef<HTMLDivElement>(null)

  useLayoutEffect(() => {
    const menu = menuRef.current
    const map = menu?.parentElement
    if (!menu || !map) return

    const positionMenu = () => {
      const maxLeft = map.clientWidth - menu.offsetWidth
      const maxTop = map.clientHeight - menu.offsetHeight
      menu.style.left = `${Math.max(0, Math.min(x + 8, maxLeft))}px`
      menu.style.top = `${Math.max(0, Math.min(y + 8, maxTop))}px`
    }

    positionMenu()
    const observer = new ResizeObserver(positionMenu)
    observer.observe(map)
    observer.observe(menu)
    return () => observer.disconnect()
  }, [x, y])

  return (
    <div
      ref={menuRef}
      className="absolute z-[4500] max-h-full max-w-full overflow-auto"
    >
      <Card className="w-[180px] overflow-hidden rounded-xl bg-white/95 py-2 shadow-xl">
        <MenuRow
          icon={<CrosshairIcon />}
          label={t('general.center_map_here')}
          onClick={onCenterHere}
        />
        <MenuRow
          icon={<LocationIcon />}
          label={t('general.new')}
          onClick={onCreateThing}
          disabled={!canWrite}
          title={canWrite ? undefined : t('general.read_only')}
        />
        <MenuRow
          icon={<ImportFileIcon />}
          label="Import from file"
          onClick={onImportFromFile}
          disabled={!canWrite}
          title={canWrite ? undefined : t('general.read_only')}
        />

        <div className="mx-3 my-1 border-t border-default-200" />

        <MenuRow icon={<ZoomInIcon />} label="Zoom In" onClick={onZoomIn} />
        <MenuRow icon={<ZoomOutIcon />} label="Zoom Out" onClick={onZoomOut} />
      </Card>
    </div>
  )
}
