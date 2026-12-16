import { localQcHref, localQcSelection } from '@/features/qc-local/lib/entry'

import { redirect } from 'next/navigation'

export default async function Page({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  redirect(localQcHref(localQcSelection(await searchParams)))
}
