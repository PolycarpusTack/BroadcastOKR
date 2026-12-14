/**
 * The bridge sends a refused SSO sign-in back to `/?signin=<reason>` (threat
 * model T4, `bridge/signInPolicy.cjs`). This turns the reason into the line the
 * sign-in card shows; anything unknown shows nothing.
 */
const MESSAGES: Record<string, string> = {
  domain_not_allowed: 'Your account is not from an organisation this instance admits. Sign in with your work account, or ask the instance owner.',
  email_unverified: 'Your identity provider has not verified your e-mail address, so this instance cannot admit it.',
  no_email: 'Your identity provider did not share an e-mail address, so this instance cannot check where your account is from.',
};

export function signInRefusalMessage(search: string): string | null {
  const reason = new URLSearchParams(search).get('signin');
  return reason ? MESSAGES[reason] ?? null : null;
}
