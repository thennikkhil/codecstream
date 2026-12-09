export const guestEmail = "guest@heynik.me";

// Older Docker configurations use this pair for the shared guest login.
function usesGuestDemoCredentials() {
  return process.env.DEMO_EMAIL?.trim().toLowerCase() === guestEmail && Boolean(process.env.DEMO_PASSWORD);
}

export function guestPassword() {
  return process.env.GUEST_PASSWORD || (usesGuestDemoCredentials() ? process.env.DEMO_PASSWORD : undefined);
}

export function isRetiredDemo(email: string) {
  return email.toLowerCase() === process.env.DEMO_EMAIL?.trim().toLowerCase() && !usesGuestDemoCredentials();
}
