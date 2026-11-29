export type BarTicketRecord = {
  id: string
  reference: string
  originalTable: string | null
  currentTable: string | null
  createdAt: string
  status: string
  failureCode: string | null
  lines: {name: string; quantity: string | null; note?: string | null}[]
  copies: {id: string; status: string; failureCode: string | null}[]
  blockReason: string | null
}
