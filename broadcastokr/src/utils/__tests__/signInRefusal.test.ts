import { describe, it, expect } from 'vitest';
import { signInRefusalMessage } from '../signInRefusal';

describe('signInRefusalMessage', () => {
  it('explains each reason the bridge sends', () => {
    for (const reason of ['domain_not_allowed', 'email_unverified', 'no_email']) {
      expect(signInRefusalMessage(`?signin=${reason}`)).toMatch(/\w/);
    }
  });

  it('shows nothing without a reason or for one it does not know', () => {
    expect(signInRefusalMessage('')).toBeNull();
    expect(signInRefusalMessage('?other=1')).toBeNull();
    expect(signInRefusalMessage('?signin=<script>')).toBeNull();
  });
});
