import {describe, expect, it} from 'vitest';
import {isActiveTicketStatus, isVisibleInMyTicketsStatus} from './ticketing';

describe('ticketing status predicates', () => {
  it('recognizes the active ticket states', () => {
    expect(isActiveTicketStatus('valid')).toBe(true);
    expect(isActiveTicketStatus('used')).toBe(true);
    expect(isActiveTicketStatus('refunded')).toBe(false);
    expect(isActiveTicketStatus('expired')).toBe(false);
  });

  it('recognizes ticket states that remain visible to the owner', () => {
    expect(isVisibleInMyTicketsStatus('valid')).toBe(true);
    expect(isVisibleInMyTicketsStatus('used')).toBe(true);
    expect(isVisibleInMyTicketsStatus('refunded')).toBe(true);
    expect(isVisibleInMyTicketsStatus('expired')).toBe(false);
  });
});
