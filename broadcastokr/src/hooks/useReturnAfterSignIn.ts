import { useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import type { AuthStatus } from '../context/AuthContext';
import { takeReturnTo } from '../utils/returnTo';

/**
 * Once the session is ready, go back to the page kept before the SSO redirect
 * (r1-findings #41). Call it in the component that renders the routes: a
 * parent's effect runs after its children's, so this lands after the root
 * route's `<Navigate to="/dashboard">` and wins, in the same commit.
 */
export function useReturnAfterSignIn(authStatus: AuthStatus): void {
  const navigate = useNavigate();
  useEffect(() => {
    if (authStatus !== 'ready') return;
    const hash = takeReturnTo();
    if (hash) navigate(hash.slice(1), { replace: true });
  }, [authStatus, navigate]);
}
