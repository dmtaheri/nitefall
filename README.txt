Nitefall local matchmaking update
=================================
PRIVATE DEVELOPMENT ONLY. The server must remain bound to 127.0.0.1.
This patch connects existing Start/Next/Stop buttons to real Socket.IO
match events on localhost. Remote video, audio, messages, reporting
and production moderation are NOT implemented. Camera and mic stay local.
Use test adults only; the existing checkbox is not age assurance.

Files to replace (back up your existing versions first):
  matchmaking.js
  public/js/app.js
  public/js/socket-client.js
No changes to your index.html or server.js are required if you followed
the preceding steps and included the Socket.IO scripts and matchmaking
registration.

The server rejects invalid coarse coordinates and radii, requires both
users' radius limits, and skips the immediate previous partner. It does
not verify actual physical location. Its broad bounding box is not an
exact state boundary. No coordinates or contact details are sent to peers.

Start two localhost tabs, confirm adult eligibility, select the same city
and a compatible radius, enable camera/mic in both, then Start. The first
waits; the second matches. Next will not immediately repeat the same
partner. Stop or close the tab to release the match. Refresh both tabs
or start a third tab to test another match.

Standalone module logic check: node test-matchmaking.cjs
