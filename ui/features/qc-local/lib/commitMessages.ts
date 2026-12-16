export const OPERATION_MESSAGE_BYTES = 120
export const COMBINED_MESSAGE_LIMIT = Number(
  process.env.NEXT_PUBLIC_LOCAL_QC_COMBINED_MESSAGE_LIMIT ?? 512
)

/** UI feedback mirrors Python validation; Python remains the publication gate. */
export function operationMessageStatus(value: string) {
  const bytes = new TextEncoder().encode(value).length
  const error = !value.trim()
    ? 'required'
    : !/^[\x20-\x7e]*$/.test(value)
      ? 'ascii'
      : bytes > OPERATION_MESSAGE_BYTES
        ? 'length'
        : null
  return { bytes, error, valid: error === null }
}
