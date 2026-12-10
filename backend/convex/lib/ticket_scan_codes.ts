const TICKET_SCAN_CODE_BYTE_LENGTH = 24;

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join(
    '',
  );
}

/**
 * Opaque scan token stored in `tickets.qrCode` and encoded into the QR payload.
 *
 * Rotating it invalidates previously downloaded PDFs, which is what makes a
 * transfer safe: the sender's old QR stops resolving at the door.
 */
export function generateTicketScanCode(): string {
  const bytes = new Uint8Array(TICKET_SCAN_CODE_BYTE_LENGTH);
  crypto.getRandomValues(bytes);
  return `tkt_${bytesToHex(bytes)}`;
}
