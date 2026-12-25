# Nitefall — backend-ready frontend
A private, simulated prototype, not a public video chat service. The visual design is unchanged. No real stranger connections, SMS, server reporting, analytics, or age verification are implemented. Do not publicly deploy this as a live service.

## Files
- public/index.html — page shell and metadata
- public/css/styles.css — existing visual design and responsive/accessibility CSS
- public/js/startup.js — loading and error screen
- public/js/demo-matchmaking.js — fictional guest selector and scripted chat replies
- public/js/app.js — interface, local camera/microphone, preferences, simulated queue, and popups
- public/assets/ — compressed existing demo portraits, brand images, historical policy snapshot
- tests/ — dependency-free Node.js VM tests using simulated browser APIs

Open public/index.html for a preview. For realistic camera tests, serve the public folder over localhost (desktop only) or a restricted, temporary HTTPS test origin (phones). Never expose the dev machine or an unmoderated stranger-matching service. Cameras and microphone always stay on the local device in this version. By default the browser requests an approximate IP city from ipapi.co or IP.SB; these providers receive the public IP. Optional GPS and manual city selection override that estimate without sending precise GPS coordinates to those providers.

After installing Node.js, run these from the extracted project folder:
    node tests/features.cjs
    node tests/lifecycle.cjs
    node tests/gps-location.cjs
    node tests/default-ip.cjs

## Manual browser QA still required
Physical devices were not available for this revision. Browser runtimes were also unavailable in the execution environment; the automated tests mock media streams, network and DOM behavior and cannot replace real browser tests.
- iPhone Safari / Android Chrome: test first visit, portrait/landscape, on-screen keyboard, city search, 18+ modal, scrolling, buttons and safe areas.
- Desktop Chrome/Edge/Firefox: test layout, keyboard Tab/Shift+Tab/Esc, dialog focus return and 200% zoom.
- Camera/mic: allow both, deny each permission individually, retry, unplug camera, switch camera, stop and leave. Ensure browser recording indicators stop on exit.
- Search: rapidly click Start and Next; verify one queue and no skipped matches. Confirm Stop works at all times.
- Connectivity: interrupt Wi-Fi and reconnect or switch to cellular; confirm draft survives reconnect and no stale chat/search reappears.
- Refresh/close/back: media tracks and queue should be stopped; returning requires a fresh adult confirmation and location.
- Reduced motion: enable the OS/browser accessibility setting and confirm spinners/transitions reduce.
- Verify screenshots and accessibility with real browsers before public use.

## Backend integration boundary
Do not switch a flag to claim the demo is live. Implement a separate actual service and explicit server-owned state adapter, then wire real transport events to the UI. The demo adapter only returns local fictional data. The server must enforce age assurance, location/radius eligibility, schedules, queue membership, rate limits, reporting and blocking. Use WebRTC with authenticated, short-lived TURN credentials and appropriate IP privacy. Keep sensitive data out of the public folder. Use HTTPS. Add moderation, legal review and abuse response before public launch.

Social link preview metadata points to the included asset; replace with an absolute public HTTPS URL and set canonical/OG URL after choosing a domain.
