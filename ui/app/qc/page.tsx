import LocalQcEditorPage from '@/features/qc-local/components/LocalQcEditorPage'
import { localQcSelection } from '@/features/qc-local/lib/entry'

export default async function Page({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const selection = localQcSelection(await searchParams)
  return (
    <LocalQcEditorPage
      key={JSON.stringify(selection)}
      initialSelection={selection}
    />
  )
}
