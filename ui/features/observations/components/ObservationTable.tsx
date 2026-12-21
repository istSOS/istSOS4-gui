'use client'

import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import TableColumnMenu from '@/components/table/TableColumnMenu'
import TablePagination from '@/components/table/TablePagination'
import { tableStyles } from '@/components/table/tableStyles'

export const PAGE_SIZE = 25
const BROWSE_ROW_HEIGHT = 36
export type ObservationColumn = {
  uid: string
  name: string
  header?: ReactNode
  numeric?: boolean
  group?: string
}

/** Shared selection, column visibility and pagination for browsing and Edit/QC. */
export default function ObservationTable<
  Row extends { key: string; time: string },
>({
  rows,
  columns,
  selected,
  onSelect,
  onSelectCheckbox,
  page,
  onPage,
  renderCells,
  disabled = false,
  continuous = false,
  defaultColumns = 'all',
  focusKey,
  maxHeight = 'min(42dvh,380px)',
  totalRows,
  onUserScroll,
  syncRef,
}: {
  rows: Row[]
  totalRows?: number
  columns: ObservationColumn[]
  selected: string[]
  onSelect: (keys: string[]) => void
  onSelectCheckbox?: (key: string, range: boolean) => void
  page: number
  onPage: (page: number) => void
  renderCells: (row: Row, visible: (key: string) => boolean) => ReactNode
  continuous?: boolean
  disabled?: boolean
  defaultColumns?: 'all' | Set<string>
  maxHeight?: string
  focusKey?: string | null
  /** The top row after a scroll by the user (not by code). */
  onUserScroll?: (topRow: Row) => void
  /** Registers a "scroll to the first row matching" handle; returns cleanup. */
  syncRef?: (
    scrollTo: (match: (row: Row) => boolean) => void
  ) => (() => void) | void
}) {
  const { t } = useTranslation()
  const scrollRef = useRef<HTMLDivElement>(null)
  const selectAllRef = useRef<HTMLInputElement>(null)
  const [visibleColumns, setVisibleColumns] = useState(defaultColumns)
  const [scrollTop, setScrollTop] = useState(0)
  const [viewportHeight, setViewportHeight] = useState(380)
  const scrollPageRef = useRef<number | null>(null)
  // Set while code moves the scroller, so its scroll event is not the user's.
  const programmaticRef = useRef(false)
  const scrollByCode = (scroller: HTMLDivElement, top: number) => {
    const before = scroller.scrollTop
    scroller.scrollTop = top
    if (scroller.scrollTop !== before) programmaticRef.current = true
    setScrollTop(scroller.scrollTop)
  }
  const rowsRef = useRef(rows)
  useEffect(() => {
    rowsRef.current = rows
  }, [rows])
  const firstKey = rows[0]?.key
  const lastKey = rows.at(-1)?.key
  const selectedKeys = useMemo(() => new Set(selected), [selected])
  const selectedCount = rows.filter((row) => selectedKeys.has(row.key)).length
  const allSelected = rows.length > 0 && selectedCount === rows.length
  const partlySelected = selectedCount > 0 && !allSelected
  const currentPage = Math.min(
    page,
    Math.max(0, Math.ceil((totalRows ?? rows.length) / PAGE_SIZE) - 1)
  )
  const focusPage = continuous ? null : currentPage
  const focusSelection = focusKey ? selected : null
  // Details renders only the viewport and one page of overscan on either side.
  // Fixed-height browsing rows keep page jumps and scrollbar positions exact.
  const startIndex =
    totalRows !== undefined
      ? 0
      : continuous
        ? Math.max(0, Math.floor(scrollTop / BROWSE_ROW_HEIGHT) - PAGE_SIZE)
        : currentPage * PAGE_SIZE
  const endIndex =
    totalRows !== undefined
      ? rows.length
      : continuous
        ? Math.min(
            rows.length,
            Math.ceil((scrollTop + viewportHeight) / BROWSE_ROW_HEIGHT) +
              PAGE_SIZE
          )
        : Math.min(rows.length, (currentPage + 1) * PAGE_SIZE)
  const shown = rows.slice(startIndex, endIndex)
  const scrollToIndex = (index: number) => {
    const scroller = scrollRef.current
    if (!scroller) return
    scroller.scrollTop = continuous ? index * BROWSE_ROW_HEIGHT : 0
    setScrollTop(scroller.scrollTop)
  }
  const selectedColumns =
    visibleColumns === 'all' ||
    !columns.some((column) => visibleColumns.has(column.uid))
      ? 'all'
      : visibleColumns
  const visible = (key: string) =>
    selectedColumns === 'all' || selectedColumns.has(key)
  const shownColumns = columns.filter((column) => visible(column.uid))
  const columnGroups: { name?: string; columns: ObservationColumn[] }[] = []
  for (const column of shownColumns) {
    const previous = columnGroups.at(-1)
    if (column.group && previous?.name === column.group)
      previous.columns.push(column)
    else columnGroups.push({ name: column.group, columns: [column] })
  }
  const grouped = columnGroups.some(({ name }) => name)
  const header = `${tableStyles.headerCell} ${tableStyles.header} text-left`
  const columnHeader = (column: ObservationColumn, rowSpan?: number) => (
    <th
      key={column.uid}
      scope="col"
      data-column={column.uid}
      rowSpan={rowSpan}
      className={`${header} ${column.numeric ? '!text-right' : ''}`}
    >
      {column.header ?? column.name}
    </th>
  )

  useEffect(() => {
    if (continuous && scrollPageRef.current === currentPage) {
      scrollPageRef.current = null
      return
    }
    const scroller = scrollRef.current
    if (scroller) {
      scroller.scrollTop = continuous
        ? currentPage * PAGE_SIZE * BROWSE_ROW_HEIGHT
        : 0
      setScrollTop(scroller.scrollTop)
    }
  }, [currentPage, continuous, firstKey, lastKey, rows.length])
  useEffect(() => {
    const scroller = scrollRef.current
    if (!continuous || !scroller) return
    const resize = new ResizeObserver(() =>
      setViewportHeight(scroller.clientHeight)
    )
    resize.observe(scroller)
    setViewportHeight(scroller.clientHeight)
    return () => resize.disconnect()
  }, [continuous])
  useEffect(() => {
    if (selectAllRef.current)
      selectAllRef.current.indeterminate = partlySelected
  }, [partlySelected])
  useEffect(() => {
    if (!focusKey || !focusSelection?.length) return
    if (continuous) {
      const index = rowsRef.current.findIndex((row) => row.key === focusKey)
      const scroller = scrollRef.current
      if (index >= 0 && scroller)
        scrollByCode(scroller, index * BROWSE_ROW_HEIGHT)
      return
    }
    const target = Array.from(
      scrollRef.current?.querySelectorAll<HTMLElement>('[data-row-key]') ?? []
    ).find((row) => row.dataset.rowKey === focusKey)
    if (target && scrollRef.current) {
      // Scroll only this table; do not move the modal or the page behind it.
      const headerHeight =
        scrollRef.current.querySelector('thead')?.offsetHeight ?? 36
      scrollRef.current.scrollTop +=
        target.getBoundingClientRect().top -
        scrollRef.current.getBoundingClientRect().top -
        headerHeight
    }
  }, [focusKey, focusSelection, continuous, focusPage, firstKey, lastKey])
  useEffect(() => {
    if (!syncRef || !continuous) return
    return syncRef((match) => {
      const index = rowsRef.current.findIndex(match)
      const scroller = scrollRef.current
      if (scroller)
        scrollByCode(
          scroller,
          (index < 0 ? rowsRef.current.length - 1 : index) * BROWSE_ROW_HEIGHT
        )
    })
  }, [syncRef, continuous])

  return (
    <div className="min-h-0 min-w-0 space-y-1 bg-content1">
      <div
        ref={scrollRef}
        onScroll={
          continuous
            ? (event) => {
                const scroller = event.currentTarget
                // Commit an active editor before virtualization removes its row.
                const focused = document.activeElement
                const focusedRow =
                  focused?.closest<HTMLElement>('[data-row-index]')
                if (
                  focused instanceof HTMLElement &&
                  focusedRow &&
                  scroller.contains(focused)
                ) {
                  const rowIndex = Number(focusedRow.dataset.rowIndex)
                  const start = Math.max(
                    0,
                    Math.floor(scroller.scrollTop / BROWSE_ROW_HEIGHT) -
                      PAGE_SIZE
                  )
                  const end =
                    Math.ceil(
                      (scroller.scrollTop + viewportHeight) / BROWSE_ROW_HEIGHT
                    ) + PAGE_SIZE
                  if (rowIndex < start || rowIndex >= end) focused.blur()
                }
                setScrollTop(scroller.scrollTop)
                if (programmaticRef.current) programmaticRef.current = false
                else
                  onUserScroll?.(
                    rows[Math.floor(scroller.scrollTop / BROWSE_ROW_HEIGHT)] ??
                      rows.at(-1)!
                  )
                const atBottom =
                  scroller.scrollTop > 0 &&
                  scroller.scrollTop + scroller.clientHeight >=
                    scroller.scrollHeight - 1
                const index = atBottom
                  ? rows.length - 1
                  : Math.floor(scroller.scrollTop / BROWSE_ROW_HEIGHT)
                const nextPage = Math.max(
                  0,
                  Math.min(
                    Math.floor(index / PAGE_SIZE),
                    Math.ceil(rows.length / PAGE_SIZE) - 1
                  )
                )
                if (nextPage !== currentPage) {
                  scrollPageRef.current = nextPage
                  onPage(nextPage)
                }
              }
            : undefined
        }
        style={{ maxHeight, overflowAnchor: continuous ? 'none' : undefined }}
        className="overflow-auto focus-visible:outline-2 focus-visible:outline-primary"
        tabIndex={0}
        role="region"
        aria-label={t('qc.table_label')}
      >
        <table
          className="w-full border-collapse"
          aria-label={t('qc.table_label')}
          aria-rowcount={continuous ? rows.length + 1 : undefined}
        >
          {grouped && (
            <>
              <colgroup />
              {columnGroups.map(({ columns }) => (
                <colgroup key={columns[0].uid} span={columns.length} />
              ))}
              <colgroup />
            </>
          )}
          <thead className="sticky top-0 z-10">
            <tr>
              <th
                scope="col"
                data-column="selection"
                rowSpan={grouped ? 2 : undefined}
                className={`${header} w-8`}
              >
                <input
                  ref={selectAllRef}
                  type="checkbox"
                  aria-label={t(
                    totalRows === undefined
                      ? 'qc.select_filtered'
                      : 'qc.select_page'
                  )}
                  aria-checked={partlySelected ? 'mixed' : allSelected}
                  checked={allSelected}
                  disabled={disabled || !rows.length}
                  onChange={(event) => {
                    const keys = new Set(rows.map((row) => row.key))
                    onSelect(
                      event.target.checked
                        ? [...new Set([...selected, ...keys])]
                        : selected.filter((key) => !keys.has(key))
                    )
                  }}
                />
              </th>
              {columnGroups.map(({ name, columns }) =>
                name ? (
                  <th
                    key={columns[0].uid}
                    scope="colgroup"
                    colSpan={columns.length}
                    className={`${header} !text-center`}
                  >
                    {name}
                  </th>
                ) : (
                  columnHeader(columns[0], grouped ? 2 : undefined)
                )
              )}
              <th
                scope="col"
                rowSpan={grouped ? 2 : undefined}
                className={`${header} ${tableStyles.columnOptions}`}
              >
                <TableColumnMenu
                  columns={columns}
                  selectedKeys={selectedColumns}
                  label={t('general.columns')}
                  onSelectionChange={(keys) => {
                    if (keys === 'all') setVisibleColumns('all')
                    else if (keys instanceof Set && keys.size)
                      setVisibleColumns(new Set(Array.from(keys, String)))
                  }}
                />
              </th>
            </tr>
            {grouped && (
              <tr>
                {columnGroups.flatMap(({ name, columns }) =>
                  name ? columns.map((column) => columnHeader(column)) : []
                )}
              </tr>
            )}
          </thead>
          <tbody>
            {continuous && startIndex > 0 && (
              <tr aria-hidden="true">
                <td
                  colSpan={shownColumns.length + 2}
                  style={{
                    height: startIndex * BROWSE_ROW_HEIGHT,
                    padding: 0,
                    border: 0,
                  }}
                />
              </tr>
            )}
            {shown.map((row, rowIndex) => (
              <tr
                key={row.key}
                data-row-key={row.key}
                data-row-index={continuous ? startIndex + rowIndex : undefined}
                aria-rowindex={
                  continuous ? startIndex + rowIndex + 2 : undefined
                }
                style={continuous ? { height: BROWSE_ROW_HEIGHT } : undefined}
                aria-selected={selectedKeys.has(row.key)}
                className={`${tableStyles.row} ${continuous ? ((startIndex + rowIndex) % 2 ? 'bg-default-100' : 'bg-content1') : `bg-content1 ${tableStyles.stripedRow}`} ${selectedKeys.has(row.key) ? tableStyles.selectedRow : ''}`}
              >
                <td className={tableStyles.cell}>
                  <input
                    type="checkbox"
                    aria-label={`${t('qc.select_row')} ${row.time}`}
                    checked={selectedKeys.has(row.key)}
                    disabled={disabled}
                    title={
                      onSelectCheckbox
                        ? t('qc.local.selection_checkbox_help')
                        : undefined
                    }
                    onChange={(event) => {
                      if (onSelectCheckbox) {
                        onSelectCheckbox(
                          row.key,
                          (event.nativeEvent as MouseEvent).shiftKey
                        )
                        return
                      }
                      onSelect(
                        selectedKeys.has(row.key)
                          ? selected.filter((key) => key !== row.key)
                          : [...selected, row.key]
                      )
                    }}
                  />
                </td>
                {renderCells(row, visible)}
                <td
                  className={`${tableStyles.cell} sticky right-0 bg-inherit`}
                />
              </tr>
            ))}
            {continuous && endIndex < rows.length && (
              <tr aria-hidden="true">
                <td
                  colSpan={shownColumns.length + 2}
                  style={{
                    height: (rows.length - endIndex) * BROWSE_ROW_HEIGHT,
                    padding: 0,
                    border: 0,
                  }}
                />
              </tr>
            )}
            {!shown.length && (
              <tr>
                <td
                  colSpan={shownColumns.length + 2}
                  className={tableStyles.empty}
                >
                  {t('qc.no_rows')}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      <TablePagination
        page={currentPage + 1}
        pages={Math.max(1, Math.ceil((totalRows ?? rows.length) / PAGE_SIZE))}
        onPage={(next) => {
          scrollPageRef.current = null
          scrollToIndex((next - 1) * PAGE_SIZE)
          onPage(next - 1)
        }}
        total={`${t('general.total')}: ${(totalRows ?? rows.length).toLocaleString()}`}
      />
    </div>
  )
}
