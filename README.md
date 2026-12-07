# codecstream

Video infrastructure, not a YouTube clone. The dashboard is the first customer of my own API.

For guest sign-in, set `GUEST_PASSWORD` in the API environment and run
`pnpm --filter api exec tsx scripts/seed-guest.ts` once against the deployment database.
Use `OWNER_EMAIL=thenikhikkumar@gmail.com` for the owner. Interviewers share the
verified guest library and its regular upload quota.
