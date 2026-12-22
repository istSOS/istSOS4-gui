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
import type { FormTabKey } from '@/features/forms/components/wizard/types'
import { Card } from '@heroui/card'
import type { ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'

import {
  ChevronDownIcon,
  CrosshairIcon,
  DatastreamIcon,
  ImportFileIcon,
  LocationIcon,
  ObservedPropertyIcon,
  PlusIcon,
  SensorIcon,
  ThingIcon,
  ZoomInIcon,
  ZoomOutIcon,
} from '@/components/icons'

import { useAuth } from '@/context/AuthContext'

type Props = {
  x: number
  y: number
  onCenterHere?: () => void
  /** No entity: guided setup; an entity: that entity alone */
  onCreate: (single?: FormTabKey) => void
  onImportFromFile: () => void
  onZoomIn?: () => void
  onZoomOut?: () => void
  /** Hides create/import actions — the map is read-only while viewing an As-Of snapshot */
  isSnapshot?: boolean
}

const SINGLE_ENTITIES: [FormTabKey, ReactNode][] = [
  ['thing', <ThingIcon key="thing" size={18} />],
  ['location', <LocationIcon key="location" size={18} />],
  ['sensor', <SensorIcon key="sensor" size={18} />],
  ['observedProperty', <ObservedPropertyIcon key="op" size={18} />],
  ['datastream', <DatastreamIcon key="datastream" size={18} />],
]

function MenuRow({
  icon,
  label,
  onClick,
  disabled,
  title,
  trailing,
}: {
  icon: ReactNode
  label: string
  onClick: () => void
  disabled?: boolean
  title?: string
  trailing?: ReactNode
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
      <span className="flex-1">{label}</span>
      {trailing}
    </button>
  )
}

export default function MapContextMenu({
  x,
  y,
  onCenterHere,
  onCreate,
  onImportFromFile,
  onZoomIn,
  onZoomOut,
  isSnapshot = false,
}: Props) {
  const { t } = useTranslation()
  const { canWrite } = useAuth()
  const hasTopActions = Boolean(onCenterHere) || !isSnapshot
  const hasZoomActions = Boolean(onZoomIn || onZoomOut)

  if (!hasTopActions && !hasZoomActions) return null

  return createPortal(
    <div
      className="fixed z-[4500]"
      style={{ left: x, top: y, transform: 'translate(8px, 8px)' }}
    >
      <Card className="w-[200px] overflow-visible rounded-xl bg-white/95 py-2 shadow-xl">
        {onCenterHere && (
          <MenuRow
            icon={<CrosshairIcon />}
            label={t('general.center_map_here')}
            onClick={onCenterHere}
          />
        )}
        {!isSnapshot && (
          <>
            {canWrite ? (
              // Hover or keyboard focus opens the "New" flyout.
              <div className="group relative">
                <MenuRow
                  icon={<PlusIcon size={16} />}
                  label={t('general.new')}
                  onClick={() => undefined}
                  trailing={
                    <ChevronDownIcon size={14} className="-rotate-90" />
                  }
                />
                <div className="absolute left-full top-0 hidden pl-1 group-focus-within:block group-hover:block">
                  <Card className="w-[220px] rounded-xl bg-white/95 py-2 shadow-xl">
                    <MenuRow
                      icon={<PlusIcon size={16} />}
                      label={t('map.create_guided')}
                      onClick={() => onCreate()}
                    />
                    <div className="mx-3 my-1 border-t border-default-200" />
                    {SINGLE_ENTITIES.map(([entity, icon]) => (
                      <MenuRow
                        key={entity}
                        icon={icon}
                        label={t(`map.create_${entity}`)}
                        onClick={() => onCreate(entity)}
                      />
                    ))}
                  </Card>
                </div>
              </div>
            ) : (
              <MenuRow
                icon={<PlusIcon size={16} />}
                label={t('general.new')}
                onClick={() => undefined}
                disabled
                title={t('general.read_only')}
              />
            )}
            <MenuRow
              icon={<ImportFileIcon />}
              label={t('import.actions.import_from_file')}
              onClick={onImportFromFile}
              disabled={!canWrite}
              title={canWrite ? undefined : t('general.read_only')}
            />
          </>
        )}

        {hasTopActions && hasZoomActions && (
          <div className="mx-3 my-1 border-t border-default-200" />
        )}
        {onZoomIn && (
          <MenuRow icon={<ZoomInIcon />} label="Zoom In" onClick={onZoomIn} />
        )}
        {onZoomOut && (
          <MenuRow
            icon={<ZoomOutIcon />}
            label="Zoom Out"
            onClick={onZoomOut}
          />
        )}
      </Card>
    </div>,
    document.body
  )
}
