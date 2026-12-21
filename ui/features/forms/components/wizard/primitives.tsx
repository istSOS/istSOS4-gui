'use client'

import { Button } from '@heroui/button'
import { Tooltip } from '@heroui/tooltip'
import type { ReactNode } from 'react'

import { DeleteIcon, PlusIcon } from '@/components/icons'

/** Card-style hint for an icon action; above the modal (z-6001). */
function ActionTip({
  label,
  children,
}: {
  label: string
  children: ReactNode
}) {
  return (
    <Tooltip
      content={label}
      delay={300}
      closeDelay={0}
      classNames={{
        base: 'z-[6200]',
        content:
          'rounded-lg border border-default-200 px-2 py-1 text-[11px] text-default-700 shadow-[0_6px_20px_rgba(15,23,42,0.10)]',
      }}
    >
      {children}
    </Tooltip>
  )
}

/** The one "add" action of the forms: "+ label", primary text. */
export function AddButton({
  label,
  onClick,
  disabled,
  hint,
}: {
  label: string
  onClick: () => void
  disabled?: boolean
  /** Why it is disabled, shown on hover. */
  hint?: string
}) {
  const button = (
    <Button
      size="sm"
      variant="light"
      color="primary"
      radius="sm"
      className="h-7 shrink-0 gap-1 px-2 text-xs font-medium"
      startContent={<PlusIcon size={14} />}
      isDisabled={disabled}
      onPress={onClick}
    >
      {label}
    </Button>
  )
  // A disabled button gets no hover: the wrapper carries the hint.
  return disabled && hint ? (
    <ActionTip label={hint}>
      <span>{button}</span>
    </ActionTip>
  ) : (
    button
  )
}

/** Small icon-only action with its tooltip. */
export function IconAction({
  label,
  onPress,
  disabled,
  danger,
  children,
  ...rest
}: {
  label: string
  onPress: () => void
  disabled?: boolean
  danger?: boolean
  children: ReactNode
  'aria-label'?: string
}) {
  return (
    <ActionTip label={label}>
      <Button
        isIconOnly
        size="sm"
        variant="light"
        radius="sm"
        aria-label={rest['aria-label'] ?? label}
        className={`h-7 w-7 min-w-7 text-default-500 ${danger ? 'data-[hover=true]:text-danger' : ''}`}
        isDisabled={disabled}
        onPress={onPress}
      >
        {children}
      </Button>
    </ActionTip>
  )
}

/** Trash icon action with its tooltip. */
export function DeleteButton({
  label,
  onClick,
}: {
  label: string
  onClick: () => void
}) {
  return (
    <IconAction label={label} onPress={onClick} danger>
      <DeleteIcon size={14} />
    </IconAction>
  )
}

/** HeroUI field look of the forms: flat fill, 12px text. */
export const fieldClassNames = {
  label: 'text-xs font-normal text-default-600',
  inputWrapper:
    'rounded-small shadow-none group-data-[focus=true]:ring-2 group-data-[focus=true]:ring-primary/40',
  input: 'text-xs',
}

/** Same look for HeroUI Select; its list opens above the modal (z-6001). */
export const selectProps = {
  size: 'sm',
  variant: 'flat',
  radius: 'sm',
  classNames: {
    label: fieldClassNames.label,
    trigger:
      'px-2 shadow-none data-[focus=true]:ring-2 data-[focus=true]:ring-primary/40',
    value: 'text-xs',
    // Room for the value in narrow parameter columns.
    selectorIcon: 'end-2',
  },
  popoverProps: { classNames: { base: 'z-[6200]' } },
} as const

export function StepCard({
  active,
  complete,
  label,
  icon,
  onClick,
}: {
  active: boolean
  complete: boolean
  label: string
  icon?: ReactNode
  onClick: () => void
}) {
  const tone = active
    ? 'border-l-primary bg-primary/5 text-primary'
    : complete
      ? 'border-l-success text-success'
      : 'border-l-transparent text-default-500 hover:bg-default-50'

  return (
    <button
      type="button"
      onClick={onClick}
      className={`w-full cursor-pointer rounded-r-small border-l-2 px-3 py-1.5 text-left transition ${tone}`}
    >
      <div className="flex items-center gap-2">
        {icon ? <span className="shrink-0">{icon}</span> : null}
        <div className="text-xs font-medium">{label}</div>
      </div>
    </button>
  )
}

export function ModeCard({
  active,
  title,
  description,
  onClick,
}: {
  active: boolean
  title: string
  description: string
  onClick: () => void
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`cursor-pointer rounded-medium border-medium px-3 py-2.5 text-left transition ${
        active
          ? 'border-primary bg-primary/5'
          : 'border-default-200 hover:border-default-400'
      }`}
    >
      <div className={`text-sm font-medium ${active ? 'text-primary' : ''}`}>
        {title}
      </div>
      <div className="mt-0.5 text-xs text-default-500">{description}</div>
    </button>
  )
}

export function SectionTitle({
  title,
  description,
}: {
  title: string
  description?: string
}) {
  return (
    <div>
      <div className="text-base font-semibold">{title}</div>
      {description ? (
        <div className="mt-0.5 text-xs text-default-500">{description}</div>
      ) : null}
    </div>
  )
}
