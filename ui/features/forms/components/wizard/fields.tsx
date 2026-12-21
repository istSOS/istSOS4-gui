'use client'

import MapComponent from '@/features/map/components/LeafletMiniMap'
import { Autocomplete, AutocompleteItem } from '@heroui/autocomplete'
import { Input, Textarea } from '@heroui/input'
import { type ComponentType, Fragment, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'

import {
  DatastreamIcon,
  DefinitionIcon,
  DescriptionIcon,
  EncodingTypeIcon,
  LocationIcon,
  MetadataIcon,
  NameIcon,
  ObservationTypeIcon,
  ObservedPropertyIcon,
  SensorIcon,
  ThingIcon,
} from '@/components/icons'

import { siteConfig } from '@/config/site'

import DatastreamPropertiesEditor from './DatastreamPropertiesEditor'
import { formatLonLat } from './coordinates'
import { AddButton, DeleteButton, fieldClassNames } from './primitives'
import {
  type DatastreamFormData,
  type EntityKey,
  type ExistingEntitySelectKey,
  type ExistingOption,
  type FormDataMap,
  type KeyValueItem,
  type LocationFormData,
  type ObservedPropertyFormData,
  type SensorFormData,
  type ThingFormData,
  createEmptyKeyValue,
} from './types'

import { managedProperties } from '../../lib/datastreamMetadata'

function FormIcon({
  icon: Icon,
  size = 18,
  tone = 'text-default-400',
}: {
  icon: ComponentType<{ size?: number }>
  size?: number
  tone?: string
}) {
  return (
    <span
      className={`inline-flex h-5 w-5 shrink-0 items-center justify-center ${tone}`}
    >
      <Icon size={size} />
    </span>
  )
}

function TextField({
  label,
  value,
  onValueChange,
  placeholder,
  icon,
  required = false,
}: {
  label: string
  value: string
  onValueChange: (value: string) => void
  placeholder?: string
  icon?: ReactNode
  required?: boolean
}) {
  return (
    <Input
      isClearable
      label={label}
      labelPlacement="outside"
      value={value}
      onValueChange={onValueChange}
      // A placeholder keeps HeroUI's label above the field.
      placeholder={placeholder ?? ' '}
      variant="flat"
      classNames={fieldClassNames}
      radius="sm"
      isRequired={required}
      startContent={icon}
      size="sm"
    />
  )
}

function TextAreaField({
  label,
  value,
  onValueChange,
  placeholder,
  icon,
  required = false,
  minRows = 3,
  fill = false,
}: {
  label: string
  value: string
  onValueChange: (value: string) => void
  placeholder?: string
  icon?: ReactNode
  required?: boolean
  minRows?: number
  /** Stretch to the height of its grid row. */
  fill?: boolean
}) {
  return (
    <Textarea
      label={label}
      labelPlacement="outside"
      value={value}
      onValueChange={onValueChange}
      // A placeholder keeps HeroUI's label above the field.
      placeholder={placeholder ?? ' '}
      variant="flat"
      classNames={
        fill
          ? {
              ...fieldClassNames,
              base: 'h-full',
              mainWrapper: 'flex-1',
              inputWrapper: `${fieldClassNames.inputWrapper} !h-full flex-1`,
              input: `${fieldClassNames.input} !h-full`,
            }
          : fieldClassNames
      }
      disableAutosize={fill}
      radius="sm"
      minRows={minRows}
      isRequired={required}
      startContent={icon}
      size="sm"
    />
  )
}

function KeyValueListField({
  label,
  items,
  onChange,
  keyLabel,
  valueLabel,
  addLabel,
  framed = true,
  showLabel = true,
  showAddButton = true,
  required = false,
}: {
  label: string
  items: KeyValueItem[]
  onChange: (items: KeyValueItem[]) => void
  keyLabel: string
  valueLabel: string
  addLabel?: string
  framed?: boolean
  showLabel?: boolean
  showAddButton?: boolean
  required?: boolean
}) {
  const { t } = useTranslation()
  const updateItem = (index: number, field: 'key' | 'value', value: string) =>
    onChange(
      items.map((item, itemIndex) =>
        itemIndex === index ? { ...item, [field]: value } : item
      )
    )

  const content = (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-3">
        <span className="text-sm font-medium">
          {showLabel ? label : null}
          {required && showLabel ? (
            <span className="text-danger"> *</span>
          ) : null}
        </span>
        {showAddButton ? (
          <AddButton
            label={addLabel ?? t('general.add_property')}
            onClick={() => onChange([...items, createEmptyKeyValue()])}
          />
        ) : null}
      </div>
      {items.length > 0 ? (
        <div className="grid grid-cols-[minmax(6rem,11rem)_minmax(0,1fr)_auto] items-center gap-x-2 gap-y-1.5 text-xs">
          <span className="text-default-500">{keyLabel}</span>
          <span className="text-default-500">{valueLabel}</span>
          <span />
          {items.map((item, index) => (
            <Fragment key={index}>
              <Input
                size="sm"
                variant="flat"
                radius="sm"
                classNames={fieldClassNames}
                aria-label={keyLabel}
                isRequired={required}
                value={item.key}
                onChange={(event) =>
                  updateItem(index, 'key', event.target.value)
                }
              />
              <Input
                size="sm"
                variant="flat"
                radius="sm"
                // JSON values (objects, numbers) read better in monospace.
                classNames={{
                  ...fieldClassNames,
                  input: `${fieldClassNames.input} ${item.valueType === 'json' ? 'font-mono' : ''}`,
                }}
                aria-label={valueLabel}
                isRequired={required}
                value={item.value}
                onChange={(event) =>
                  updateItem(index, 'value', event.target.value)
                }
              />
              <DeleteButton
                label={t('general.delete')}
                onClick={() =>
                  onChange(items.filter((_, itemIndex) => itemIndex !== index))
                }
              />
            </Fragment>
          ))}
        </div>
      ) : null}
    </div>
  )

  return framed ? (
    <div className="rounded-medium border border-default-200 p-3">
      {content}
    </div>
  ) : (
    content
  )
}

const UOM_FIELDS = ['name', 'symbol', 'definition'] as const

/** The three SensorThings UoM members; other keys are kept untouched. */
function UnitOfMeasurementField({
  items,
  onChange,
}: {
  items: KeyValueItem[]
  onChange: (items: KeyValueItem[]) => void
}) {
  const { t } = useTranslation()
  const value = (key: string) =>
    items.find((item) => item.key.trim() === key)?.value ?? ''
  const set = (key: string, next: string) =>
    onChange(
      items.some((item) => item.key.trim() === key)
        ? items.map((item) =>
            item.key.trim() === key ? { ...item, value: next } : item
          )
        : [...items, { ...createEmptyKeyValue(), key, value: next }]
    )

  return (
    <section className="space-y-2 rounded-medium border border-default-200 p-3 text-xs">
      <h3 className="text-sm font-medium">
        {t('datastreams.unit_of_measurement')}
        <span className="text-danger"> *</span>
      </h3>
      <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,2fr)]">
        {UOM_FIELDS.map((key) => (
          <Input
            key={key}
            size="sm"
            variant="flat"
            radius="sm"
            labelPlacement="outside"
            classNames={fieldClassNames}
            label={t(`datastreams.unit_of_measurement_${key}`)}
            value={value(key)}
            placeholder={t(
              `datastreams.unit_of_measurement_${key}_placeholder`
            )}
            isRequired={key !== 'definition'}
            onChange={(event) => set(key, event.target.value)}
          />
        ))}
      </div>
    </section>
  )
}

export function ExistingEntitySelect({
  entity,
  label,
  placeholder,
  value,
  options,
  onChange,
  emptyText,
  required = false,
}: {
  entity: ExistingEntitySelectKey
  label: string
  placeholder: string
  value: string
  options: ExistingOption[]
  onChange: (value: string) => void
  emptyText: string
  required?: boolean
}) {
  const entityIcons: Record<ExistingEntitySelectKey, ReactNode> = {
    thing: <FormIcon icon={ThingIcon} />,
    location: <FormIcon icon={LocationIcon} />,
    sensor: <FormIcon icon={SensorIcon} />,
    observedProperty: <FormIcon icon={ObservedPropertyIcon} />,
    datastream: <FormIcon icon={DatastreamIcon} />,
    network: <FormIcon icon={DatastreamIcon} />,
  }

  if (options.length === 0) {
    return (
      <div className="rounded-medium border border-dashed border-default-300 p-3 text-xs text-default-500">
        {emptyText}
      </div>
    )
  }

  return (
    <Autocomplete
      label={label}
      labelPlacement="outside"
      placeholder={placeholder}
      variant="flat"
      inputProps={{ classNames: fieldClassNames }}
      radius="sm"
      size="sm"
      isRequired={required}
      startContent={entityIcons[entity]}
      selectedKey={value || null}
      defaultItems={options}
      onSelectionChange={(key) => {
        onChange(key ? String(key) : '')
      }}
    >
      {(option) => (
        <AutocompleteItem key={option.value} textValue={option.label}>
          <div className="flex flex-col">
            <span>{option.label}</span>
            {option.description ? (
              <span className="line-clamp-1 text-xs text-default-500">
                {option.description}
              </span>
            ) : null}
          </div>
        </AutocompleteItem>
      )}
    </Autocomplete>
  )
}

/** Short fields stacked on the left, the description filling the right. */
function MainFields({
  children,
  description,
}: {
  children: ReactNode
  description: ReactNode
}) {
  return (
    <div className="grid gap-3 lg:grid-cols-[minmax(0,24rem)_minmax(0,1fr)]">
      {/* gap, not space-y: HeroUI's outside-label margin would override it. */}
      <div className="flex min-w-0 flex-col gap-2">{children}</div>
      {description}
    </div>
  )
}

export function EntityFields({
  entity,
  data,
  onChange,
  labels,
  existingOptions,
  showSingleAssociations = true,
  showDatastreamNetworkOnly = false,
}: {
  entity: EntityKey
  data: FormDataMap[EntityKey]
  onChange: (value: FormDataMap[EntityKey]) => void
  labels: Record<EntityKey, string>
  existingOptions?: Record<ExistingEntitySelectKey, ExistingOption[]>
  showSingleAssociations?: boolean
  showDatastreamNetworkOnly?: boolean
}) {
  const { t } = useTranslation()
  const currentThing = entity === 'thing' ? (data as ThingFormData) : null
  const currentLocation =
    entity === 'location' ? (data as LocationFormData) : null
  const currentSensor = entity === 'sensor' ? (data as SensorFormData) : null
  const currentObservedProperty =
    entity === 'observedProperty' ? (data as ObservedPropertyFormData) : null
  const currentDatastream =
    entity === 'datastream' ? (data as DatastreamFormData) : null

  const updateField = (field: string, value: unknown) => {
    onChange({ ...data, [field]: value } as FormDataMap[EntityKey])
  }

  return (
    <div className="space-y-4">
      {entity === 'thing' ? (
        <>
          <MainFields
            description={
              <TextAreaField
                label={t('things.description')}
                value={currentThing?.description ?? ''}
                onValueChange={(value) => updateField('description', value)}
                placeholder={t('things.description_placeholder')}
                icon={<FormIcon icon={DescriptionIcon} />}
                required
                fill
              />
            }
          >
            <TextField
              label={t('things.name')}
              value={currentThing?.name ?? ''}
              onValueChange={(value) => updateField('name', value)}
              placeholder={t('things.name_placeholder')}
              icon={<FormIcon icon={NameIcon} />}
              required
            />
            {showSingleAssociations ? (
              <ExistingEntitySelect
                entity="location"
                label={t('things.location')}
                placeholder={t(
                  'things.location_placeholder',
                  'Select an existing Location'
                )}
                value={currentThing?.locationId ?? ''}
                options={existingOptions?.location ?? []}
                onChange={(value) => updateField('locationId', value)}
                emptyText={t(
                  'wizard.no_existing_entities',
                  'No entities are available yet for this type in the current dataset.'
                )}
              />
            ) : null}
          </MainFields>
          <KeyValueListField
            label={t('things.properties')}
            items={currentThing?.properties ?? []}
            onChange={(items) => updateField('properties', items)}
            keyLabel={t('things.propertiesKey')}
            valueLabel={t('things.propertiesValue')}
          />
        </>
      ) : null}

      {entity === 'location' ? (
        <>
          <MainFields
            description={
              <TextAreaField
                label={t('locations.description')}
                value={currentLocation?.description ?? ''}
                onValueChange={(value) => updateField('description', value)}
                placeholder={t('locations.description_placeholder')}
                icon={<FormIcon icon={DescriptionIcon} />}
                required
                fill
              />
            }
          >
            <TextField
              label={t('locations.name')}
              value={currentLocation?.name ?? ''}
              onValueChange={(value) => updateField('name', value)}
              placeholder={t('locations.name_placeholder')}
              icon={<FormIcon icon={NameIcon} />}
              required
            />
            <TextField
              label={t('locations.encoding_type')}
              value={currentLocation?.encodingType ?? ''}
              onValueChange={(value) => updateField('encodingType', value)}
              placeholder={t('locations.encoding_type_placeholder')}
              icon={<FormIcon icon={EncodingTypeIcon} />}
              required
            />
            <TextField
              label={t('locations.coordinates')}
              value={currentLocation?.location ?? ''}
              onValueChange={(value) => updateField('location', value)}
              placeholder={t('locations.coordinates_placeholder')}
              icon={<FormIcon icon={LocationIcon} />}
              required
            />
          </MainFields>
          <div className="overflow-hidden rounded-medium border border-default-200">
            <MapComponent
              coordinates={currentLocation?.location}
              onCenterChange={(coords) => {
                updateField('location', formatLonLat(coords.lng, coords.lat))
              }}
            />
          </div>
          <KeyValueListField
            label={t('locations.properties')}
            items={currentLocation?.properties ?? []}
            onChange={(items) => updateField('properties', items)}
            keyLabel={t('locations.propertiesKey')}
            valueLabel={t('locations.propertiesValue')}
            required
          />
        </>
      ) : null}

      {entity === 'sensor' ? (
        <>
          <MainFields
            description={
              <TextAreaField
                label={t('sensors.description')}
                value={currentSensor?.description ?? ''}
                onValueChange={(value) => updateField('description', value)}
                placeholder={t('sensors.description_placeholder')}
                icon={<FormIcon icon={DescriptionIcon} />}
                required
                fill
              />
            }
          >
            <TextField
              label={t('sensors.name')}
              value={currentSensor?.name ?? ''}
              onValueChange={(value) => updateField('name', value)}
              placeholder={t('sensors.name_placeholder')}
              icon={<FormIcon icon={NameIcon} />}
              required
            />
            <TextField
              label={t('sensors.encoding_type')}
              value={currentSensor?.encodingType ?? ''}
              onValueChange={(value) => updateField('encodingType', value)}
              placeholder={t('sensors.encoding_type_placeholder')}
              icon={<FormIcon icon={EncodingTypeIcon} />}
              required
            />
            <TextField
              label={t('sensors.metadata')}
              value={currentSensor?.metadata ?? ''}
              onValueChange={(value) => updateField('metadata', value)}
              placeholder={t('sensors.metadata_placeholder')}
              icon={<FormIcon icon={MetadataIcon} />}
              required
            />
          </MainFields>
          <KeyValueListField
            label={t('sensors.properties')}
            items={currentSensor?.properties ?? []}
            onChange={(items) => updateField('properties', items)}
            keyLabel={t('sensors.propertiesKey')}
            valueLabel={t('sensors.propertiesValue')}
          />
        </>
      ) : null}

      {entity === 'observedProperty' ? (
        <>
          <MainFields
            description={
              <TextAreaField
                label={t('observedProperties.description')}
                value={currentObservedProperty?.description ?? ''}
                onValueChange={(value) => updateField('description', value)}
                placeholder={t('observedProperties.description_placeholder')}
                icon={<FormIcon icon={DescriptionIcon} />}
                required
                fill
              />
            }
          >
            <TextField
              label={t('observedProperties.name')}
              value={currentObservedProperty?.name ?? ''}
              onValueChange={(value) => updateField('name', value)}
              placeholder={t('observedProperties.name_placeholder')}
              icon={<FormIcon icon={NameIcon} />}
              required
            />
            <TextField
              label={t('observedProperties.definition')}
              value={currentObservedProperty?.definition ?? ''}
              onValueChange={(value) => updateField('definition', value)}
              placeholder={t('observedProperties.definition_placeholder')}
              icon={<FormIcon icon={DefinitionIcon} />}
              required
            />
          </MainFields>
          <KeyValueListField
            label={t('observedProperties.properties')}
            items={currentObservedProperty?.properties ?? []}
            onChange={(items) => updateField('properties', items)}
            keyLabel={t('observedProperties.propertiesKey')}
            valueLabel={t('observedProperties.propertiesValue')}
          />
        </>
      ) : null}

      {entity === 'datastream' ? (
        <>
          <MainFields
            description={
              <TextAreaField
                label={t('datastreams.description')}
                value={currentDatastream?.description ?? ''}
                onValueChange={(value) => updateField('description', value)}
                placeholder={t('datastreams.description_placeholder')}
                icon={<FormIcon icon={DescriptionIcon} />}
                required
                fill
              />
            }
          >
            <TextField
              label={t('datastreams.name')}
              value={currentDatastream?.name ?? ''}
              onValueChange={(value) => updateField('name', value)}
              placeholder={t('datastreams.name_placeholder')}
              icon={<FormIcon icon={NameIcon} />}
              required
            />
            <TextField
              label={t('datastreams.observation_type')}
              value={currentDatastream?.observationType ?? ''}
              onValueChange={(value) => updateField('observationType', value)}
              placeholder={t('datastreams.observation_type_placeholder')}
              icon={<FormIcon icon={ObservationTypeIcon} />}
              required
            />
          </MainFields>
          <UnitOfMeasurementField
            items={currentDatastream?.unitOfMeasurement ?? []}
            onChange={(items) => updateField('unitOfMeasurement', items)}
          />
          {/* Everything below is stored in the datastream's properties JSON. */}
          <section className="min-w-0 space-y-4 rounded-medium border border-default-200 p-3">
            <h3 className="text-sm font-semibold">
              {t('datastreams.properties')}
            </h3>
            <DatastreamPropertiesEditor
              part="timing"
              items={currentDatastream?.properties ?? []}
              onChange={(items) => updateField('properties', items)}
            />
            <DatastreamPropertiesEditor
              part="checks"
              items={currentDatastream?.properties ?? []}
              stored={currentDatastream?.storedConstraints}
              onChange={(items) => updateField('properties', items)}
            />
            {/* Free properties: everything the guided editor does not own. */}
            <KeyValueListField
              label={t('datastreamMetadata.otherProperties')}
              items={(currentDatastream?.properties ?? []).filter(
                (item) => !managedProperties.includes(item.key.trim())
              )}
              onChange={(items) =>
                updateField('properties', [
                  ...(currentDatastream?.properties ?? []).filter((item) =>
                    managedProperties.includes(item.key.trim())
                  ),
                  ...items,
                ])
              }
              keyLabel={t('datastreams.propertiesKey')}
              valueLabel={t('datastreams.propertiesValue')}
              framed={false}
            />
          </section>
          {showSingleAssociations ? (
            <div
              className={`grid gap-4 lg:grid-cols-2 ${
                siteConfig.networkEnabled ? 'xl:grid-cols-4' : 'xl:grid-cols-3'
              }`}
            >
              <ExistingEntitySelect
                entity="thing"
                label={t('datastreams.thing')}
                placeholder={t(
                  'datastreams.thing_placeholder',
                  'Select an existing Thing'
                )}
                value={currentDatastream?.thingId ?? ''}
                options={existingOptions?.thing ?? []}
                onChange={(value) => updateField('thingId', value)}
                required
                emptyText={t(
                  'wizard.no_existing_entities',
                  'No entities are available yet for this type in the current dataset.'
                )}
              />
              <ExistingEntitySelect
                entity="sensor"
                label={t('datastreams.sensor')}
                placeholder={t(
                  'datastreams.sensor_placeholder',
                  'Select an existing Sensor'
                )}
                value={currentDatastream?.sensorId ?? ''}
                options={existingOptions?.sensor ?? []}
                onChange={(value) => updateField('sensorId', value)}
                required
                emptyText={t(
                  'wizard.no_existing_entities',
                  'No entities are available yet for this type in the current dataset.'
                )}
              />
              <ExistingEntitySelect
                entity="observedProperty"
                label={t('datastreams.observed_property')}
                placeholder={t(
                  'datastreams.observed_property_placeholder',
                  'Select an existing Observed Property'
                )}
                value={currentDatastream?.observedPropertyId ?? ''}
                options={existingOptions?.observedProperty ?? []}
                onChange={(value) => updateField('observedPropertyId', value)}
                required
                emptyText={t(
                  'wizard.no_existing_entities',
                  'No entities are available yet for this type in the current dataset.'
                )}
              />
              {siteConfig.networkEnabled ? (
                <ExistingEntitySelect
                  entity="network"
                  label={t('datastreams.network')}
                  placeholder={t(
                    'datastreams.network_placeholder',
                    'Select an existing Network'
                  )}
                  value={currentDatastream?.networkId ?? ''}
                  options={existingOptions?.network ?? []}
                  onChange={(value) => updateField('networkId', value)}
                  required
                  emptyText={t(
                    'wizard.no_existing_entities',
                    'No entities are available yet for this type in the current dataset.'
                  )}
                />
              ) : null}
            </div>
          ) : showDatastreamNetworkOnly && siteConfig.networkEnabled ? (
            <div className="grid gap-4 lg:grid-cols-2 xl:grid-cols-4">
              <ExistingEntitySelect
                entity="network"
                label={t('datastreams.network')}
                placeholder={t(
                  'datastreams.network_placeholder',
                  'Select an existing Network'
                )}
                value={currentDatastream?.networkId ?? ''}
                options={existingOptions?.network ?? []}
                onChange={(value) => updateField('networkId', value)}
                required
                emptyText={t(
                  'wizard.no_existing_entities',
                  'No entities are available yet for this type in the current dataset.'
                )}
              />
            </div>
          ) : null}
        </>
      ) : null}
    </div>
  )
}
