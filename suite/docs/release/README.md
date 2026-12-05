# Release checklist

Per phase (spec §8), before merging:

1. `npm run compile` and `npm test` pass.
2. `npm run test:e2e` passes against the production build.
3. `docs/permissions/README.md` matches `.output/chrome-mv3/manifest.json`.
4. `docs/privacy/visible-indexes.md` matches the schema.
5. No remote code, CDN or telemetry: the build loads only bundled files.
6. Dependency audit: `npm audit` shows no known vulnerabilities.

Before publishing to the Chrome Web Store: verify the developer registration fee
and store policies at publish time, write the privacy disclosure from
`docs/privacy/`, and run the Phase 7 pilot and accessibility review.
