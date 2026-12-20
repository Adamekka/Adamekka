# GitHub profile

The profile leads with the Night Run artwork and links to the portfolio, art gallery and blog. Keep the project list on the portfolio site and leave language rankings and usage charts out of the profile.

The contacts workflow owns the section between the contacts markers and the icons in `svgs/`. Keep portfolio artwork in `profile/` so contact updates leave it alone. The stats workflow updates only the general GitHub card and stargazer list.

## App Store

Show every public app on [Rivia Corp’s US App Store account](https://apps.apple.com/us/developer/rivia-corp-s-r-o/id1698333588), including apps absent from the company homepage. Sort alphabetically by displayed name, ignoring case and accents. Break ties by ascending App Store ID. Link each ID once, even when it appears on several platforms.

**Sync App Store apps** runs daily at 05:17 UTC or manually from GitHub Actions. It manages the `APPS` block and the linked images in `profile/apps/`. Each image contains the rounded icon and its name, so they wrap together. The workflow commits only changes. Run `node .github/scripts/sync-apps.mjs` from the repository root to refresh the profile locally with Node.js 24.

If an app disappears from the developer listing, the job checks its ID separately before removing it. An empty developer catalog, inconsistent results, an API failure or invalid markers stop the update and leave the previous profile intact.

## Known gaps

If another push lands on `main` while the app sync runs, Git can reject the update. The job reports the failure and the next daily or manual run picks up the changes. The schedule avoids the other profile jobs, so the sync leaves the newer commit untouched and skips an automatic retry.
