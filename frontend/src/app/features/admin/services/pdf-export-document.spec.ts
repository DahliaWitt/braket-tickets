import {describe, expect, it, vi} from 'vitest';
import type {jsPDF as JsPDF} from 'jspdf';
import {ensurePdfSpace} from './pdf-export-document';

function createMockDoc(pageHeight: number) {
  const addPage = vi.fn();
  const doc = {
    addPage,
    internal: {
      pageSize: {
        getHeight: () => pageHeight,
      },
    },
  } as unknown as JsPDF;
  return {doc, addPage};
}

describe('ensurePdfSpace', () => {
  it('stays on the current page when content fits up to the footer margin', () => {
    const {doc, addPage} = createMockDoc(297);

    expect(ensurePdfSpace(doc, 240, 37)).toBe(240);
    expect(addPage).not.toHaveBeenCalled();
  });

  it('adds a page and returns the top margin when content would cross the footer margin', () => {
    const {doc, addPage} = createMockDoc(297);

    expect(ensurePdfSpace(doc, 240, 38)).toBe(20);
    expect(addPage).toHaveBeenCalledTimes(1);
  });
});
