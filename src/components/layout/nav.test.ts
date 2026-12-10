import { describe, expect, it } from 'vitest';
import { navFor, mobileNavFor } from './nav';

const hasBids = (items: { to: string }[]) => items.some((i) => i.to === '/app/bids');

describe('owner nav and the Bids setting', () => {
  it('shows Bids by default and when on', () => {
    expect(hasBids(navFor('owner'))).toBe(true);
    expect(hasBids(navFor('owner', { bidsEnabled: true }))).toBe(true);
  });

  it('hides Bids when the owner turned it off', () => {
    expect(hasBids(navFor('owner', { bidsEnabled: false }))).toBe(false);
    expect(hasBids(mobileNavFor('owner', { bidsEnabled: false }))).toBe(false);
  });

  it('does not change the employee menu', () => {
    expect(navFor('employee', { bidsEnabled: false })).toEqual(navFor('employee'));
  });
});
