import { describe, it, expect, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter, Routes, Route, Navigate } from 'react-router-dom';
import type { AuthStatus } from '../../context/AuthContext';
import { useReturnAfterSignIn } from '../useReturnAfterSignIn';
import { rememberReturnTo } from '../../utils/returnTo';

/** The shape of App: the hook in the component that renders the routes, `/` redirecting to the dashboard. */
function Shell({ status }: { status: AuthStatus }) {
  useReturnAfterSignIn(status);
  if (status !== 'ready') return <div>sign in</div>;
  return (
    <Routes>
      <Route path="/" element={<Navigate to="/dashboard" replace />} />
      <Route path="/dashboard" element={<div>dashboard page</div>} />
      <Route path="/goals" element={<div>goals page</div>} />
    </Routes>
  );
}

describe('useReturnAfterSignIn (r1-findings #41)', () => {
  beforeEach(() => sessionStorage.clear());

  it('lands on the kept page after the callback, not on the dashboard', async () => {
    rememberReturnTo('#/goals');
    // the OIDC callback brings the browser back to '/'
    const { rerender } = render(<MemoryRouter initialEntries={['/']}><Shell status="loading" /></MemoryRouter>);
    rerender(<MemoryRouter initialEntries={['/']}><Shell status="ready" /></MemoryRouter>);
    expect(await screen.findByText('goals page')).toBeTruthy();
    expect(screen.queryByText('dashboard page')).toBeNull();
  });

  it('leaves the normal landing alone when nothing was kept', async () => {
    render(<MemoryRouter initialEntries={['/']}><Shell status="ready" /></MemoryRouter>);
    expect(await screen.findByText('dashboard page')).toBeTruthy();
  });

  it('does nothing while the session is still unknown or refused', () => {
    rememberReturnTo('#/goals');
    render(<MemoryRouter initialEntries={['/']}><Shell status="unauthenticated" /></MemoryRouter>);
    expect(screen.getByText('sign in')).toBeTruthy();
    expect(sessionStorage.getItem('brokr.returnTo')).not.toBeNull();
  });
});
