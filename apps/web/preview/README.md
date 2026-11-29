# Notebook Vercel UI review

This is a separate static UI review artifact, not the deployable Notebook service.

Build from the repository root with the locked JavaScript workspace:

```sh
npm ci --ignore-scripts
npm run build:preview --workspace @study/web
```

The isolated artifact is `apps/web/preview/dist`. Vercel should use repository
root, Vite-free/Other framework settings, and the checked-in `vercel.json`.
There are no backend or provider environment variables. Link only this
synthetic artifact for review; keep existing native/desktop deployment gates.
Use a preview branch and preview deployment, not a production promotion.

The UI uses the existing three-pane workspace, reader, conversation draft,
responsive section controls and theme/language controls with a synthetic
passage. Navigation away from the reviewer workspace shows an explicit
unavailable page rather than a login or configuration flow. File upload,
model calls, real notebook reads and saves, and question submission are not
supported. A preview pass does not establish runtime, live-provider, data
persistence, PDF-original or complete product acceptance.

No session controller or transport is instantiated. The static HTML and
hosting configuration deny outbound connections and form submission. No
private inputs, user data, credentials, production URLs, backend functions
or API proxy should be added to this review target. Vercel project protection
is managed separately from the artifact.
