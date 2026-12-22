import type {jsPDF as JsPDF} from 'jspdf';

import {BRAND_PALETTE} from '@/utils/brand-palette';

const PDF_TOP_MARGIN = 20;
const PDF_BOTTOM_MARGIN = 20;

export function getLastAutoTableFinalY(doc: JsPDF, fallbackY: number): number {
  const holder = doc as unknown as {lastAutoTable?: {finalY?: number}};
  const finalY = holder.lastAutoTable?.finalY;
  return typeof finalY === 'number' ? finalY : fallbackY;
}

/**
 * Starts a fresh page when drawing `requiredHeight` at `y` would collide with
 * the page-number footer margin. Returns the y-coordinate to draw at.
 */
export function ensurePdfSpace(
  doc: JsPDF,
  y: number,
  requiredHeight: number,
): number {
  const pageHeight = doc.internal.pageSize.getHeight();
  if (y + requiredHeight > pageHeight - PDF_BOTTOM_MARGIN) {
    doc.addPage();
    return PDF_TOP_MARGIN;
  }
  return y;
}

export function addPdfPageNumbers(doc: JsPDF): void {
  const pageCount = doc.getNumberOfPages();
  for (let i = 1; i <= pageCount; i++) {
    doc.setPage(i);
    doc.setFontSize(8);
    doc.setTextColor(BRAND_PALETTE.mutedForeground);
    doc.setFont('helvetica', 'normal');
    doc.text(
      `Page ${i} of ${pageCount}`,
      doc.internal.pageSize.getWidth() / 2,
      doc.internal.pageSize.getHeight() - 10,
      {align: 'center'},
    );
  }
}
