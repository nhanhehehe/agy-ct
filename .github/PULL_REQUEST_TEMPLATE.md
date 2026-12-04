## Summary

<!-- Describe what this PR changes and why. -->

## Related Issue

<!-- Link any related issue, e.g. Fixes #123 -->

## Checklist

- [ ] `npm run typecheck` passes
- [ ] `npm run build` succeeds (`dist/server.mjs`, `dist/hook-context.mjs`, `dist/app.html`)
- [ ] `npm test` passes without depending on personal `~/.gemini/` files
- [ ] Updated `README.md` / `CHANGELOG.md` if user-facing behavior changed
- [ ] Verified CSP compliance (no external CDN scripts/styles in `src/ui/`)
