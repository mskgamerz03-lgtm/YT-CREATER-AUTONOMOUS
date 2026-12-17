# TinyTales Studio

A parent-first dashboard for planning kid-friendly cartoon and fact videos for
YouTube Shorts. The current version is a static, installable web app (PWA) that
also works on Android through a browser's **Install app** option.

## Run locally

Serve this directory over HTTP (service workers do not run from `file://`):

```sh
python3 -m http.server 8000
```

Then open <http://localhost:8000>.

## Current features

- Create and save cartoon-story or fact-video drafts in the browser.
- Keep each item in **Needs parent review** until a parent reviews it.
- Track the source for factual claims and a child-safety checklist.
- View a weekly activity summary based on the drafts stored in this browser.
- Install the app on Android as a PWA; static files are cached for repeat visits.

## Important boundaries

This is a front-end MVP. It does not generate video/audio with AI, connect to a
YouTube channel, upload or schedule videos, or sync drafts between devices.
Those features require a secure backend, explicit YouTube OAuth authorization,
and a parent-controlled publishing step. Do not put API keys or OAuth secrets in
this repository or browser storage. Never include a child's personal details,
face, voice, or identifying information in a draft.

Drafts and report data are stored only in this browser's `localStorage`.
