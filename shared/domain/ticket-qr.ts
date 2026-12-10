/**
 * Ticket QR payload contract, shared by the backend PDF generator and the
 * frontend on-screen QR so the two cannot drift.
 *
 * The payload is `TICKET:<scan token>`. Tickets created before scan tokens
 * existed have no `qrCode`, so the payload falls back to the ticket id and the
 * scanner still resolves them.
 */
export const TICKET_QR_PREFIX = 'TICKET:';

export function ticketQrPayload(
  ticketId: string,
  qrCode?: string | null,
): string {
  return `${TICKET_QR_PREFIX}${qrCode ?? ticketId}`;
}
