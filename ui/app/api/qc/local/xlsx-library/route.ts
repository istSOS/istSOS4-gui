import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'

export const runtime = 'nodejs'

// Serve the existing installed library to the classic Pyodide Worker. No data processing.
export async function GET() {
  const packageRequire = createRequire(import.meta.url)
  const script = await readFile(
    packageRequire.resolve('xlsx/dist/xlsx.full.min.js')
  )
  return new Response(script, {
    headers: {
      'Content-Type': 'text/javascript; charset=utf-8',
      'Cache-Control': 'public, max-age=86400',
    },
  })
}
