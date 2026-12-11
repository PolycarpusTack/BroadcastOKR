import { describe, it, expect, beforeEach } from 'vitest';
import { isReturnableHash, rememberReturnTo, takeReturnTo, RETURN_TO_TTL_MS } from '../returnTo';

describe('returnTo (r1-findings #41)', () => {
  beforeEach(() => sessionStorage.clear());

  it('keeps an app route through the sign-in round trip, once', () => {
    rememberReturnTo('#/goals', 1000);
    expect(takeReturnTo(2000)).toBe('#/goals');
    expect(takeReturnTo(2000)).toBeNull();
  });

  it('keeps nested routes and a query', () => {
    rememberReturnTo('#/reports?tab=client&id=c-1', 0);
    expect(takeReturnTo(1)).toBe('#/reports?tab=client&id=c-1');
  });

  it('does not keep the root or the default page, and clears an older entry', () => {
    rememberReturnTo('#/goals', 0);
    rememberReturnTo('#/', 1);
    expect(takeReturnTo(2)).toBeNull();
    rememberReturnTo('#/dashboard', 3);
    expect(takeReturnTo(4)).toBeNull();
  });

  it('forgets an abandoned sign-in after the TTL', () => {
    rememberReturnTo('#/tasks', 0);
    expect(takeReturnTo(RETURN_TO_TTL_MS + 1)).toBeNull();
  });

  it('ignores a timestamp from the future (clock change)', () => {
    rememberReturnTo('#/tasks', 5000);
    expect(takeReturnTo(1000)).toBeNull();
  });

  it.each([
    '', '#', 'goals', '/#/goals', '#//evil.example', '#/goals<script>', '#/a b',
    'javascript:alert(1)', `#/${'a'.repeat(600)}`,
  ])('refuses %j', (hash) => {
    expect(isReturnableHash(hash)).toBe(false);
    rememberReturnTo(hash, 0);
    expect(takeReturnTo(1)).toBeNull();
  });

  it('refuses a tampered stored value', () => {
    sessionStorage.setItem('brokr.returnTo', JSON.stringify({ hash: '#//evil.example', at: 0 }));
    expect(takeReturnTo(1)).toBeNull();
    sessionStorage.setItem('brokr.returnTo', 'not json');
    expect(takeReturnTo(1)).toBeNull();
    expect(sessionStorage.getItem('brokr.returnTo')).toBeNull();
  });
});
