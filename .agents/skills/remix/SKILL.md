---
name: remix
description: Builds, reviews, and refactors Remix 3 apps using the remix package and remix/* imports. Use for application structure, routing, middleware, data, auth, UI, browser interaction, and tests; not for implementing Remix framework packages.
---

# Work on a Remix 3 app

Read the code that owns the behavior. For unfamiliar APIs, start at the installed `node_modules/remix/INDEX.md`. Follow it to a guide for the workflow and the package README or types for exact imports and options. The installed version is the reference, not Remix 2 conventions or newer online examples.

Remix JSX is not React. Don't assume React hooks or lifecycles. Check the installed interactivity guide and the app's browser entry before changing client behavior.

Run the relevant project checks. For interactive changes, exercise the behavior in a browser. For progressive enhancement, verify the ordinary document path with JavaScript disabled and the enhanced interaction with it enabled.
