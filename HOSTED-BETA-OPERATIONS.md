# Hosted beta operations

Use these tools after approval and successful CI for the exact beta release.
The dedicated beta app, private admin, and PostgreSQL listeners use loopback
ports 3200, 3201, and 55433. The isolated restore test uses loopback port
55435. Beta tools refuse occupied ports and check the database identity before
using it. Phase 4 will handle the ingress cutover.

## Prepare each identity

Follow [database and filesystem setup](HOSTED-BETA-DATABASE.md). Use separate
private directories named `Nitefall-Beta` under the database, application, and
backup accounts. Verify access and denial with those actual identities. Clone
the Nitefall GitHub repo directly into `<app root>/Control` so it has its own
Git directory and object storage. In that checkout install the locked runtime
and SAST tool dependencies using `npm ci --omit=dev --ignore-scripts` and
`npm ci --prefix tools/sast --ignore-scripts`. Verify ownership and effective
write permissions throughout the Control checkout and its installed
dependencies. Give permission to modify these files only to the beta app
identity and trusted host administrators. Use the reviewed
controller scripts from that checkout. Operational upgrades to the Control
checkout require a paused, stopped beta supervisor and controller.

- Keep the PostgreSQL cluster, administrative credentials, and migration
  credentials under the database account. The app account receives its beta
  `application.env` including the independent Access and TURN configuration.
  The backup account receives only its beta `backup.env`. Put those copies
  under each account's beta `Config` directory.
- Both the app and backup accounts need a private `Config/database.json` with
  `environment` set to `beta`, `port` set to `55433`, and `root` set to the
  absolute path of the database account's `Nitefall-Beta` directory. This is
  the identity to compare against PostgreSQL. It conveys no filesystem access.
- For a cluster provisioned with the tools here, the beta moderator can read
  the data-directory attestation function and migration ledger, while the
  migration login retains schema ownership. On a disposable older fixture,
  reprovision with these tools. For any retained beta database, have the beta
  database owner review the narrow moderator function grant before onboarding.

## Start, deploy, and roll back

Start PostgreSQL in its own foreground process as the beta database account.
For unattended operation, run that same foreground command under the
database account's Windows scheduler or a dedicated Ubuntu service. Beta app
supervision does not manage the database process.

```text
node scripts/Beta-Database.cjs start <database root> <PostgreSQL bin>
node scripts/Beta-Database.cjs status <database root>
node scripts/Beta-Database.cjs stop <database root>
```

Use the app account's `Control` checkout for the release and watchdog commands.
The repo must point to the Nitefall GitHub origin. The account's own GitHub CLI
configuration needs read access to the repo and its workflow runs for deploy.
Deploy fetches main, requires a successful latest exact-SHA run and required
security/database/beta checks, scans the candidate locally, and stages a
detached checkout and pinned dependencies. The watchdog uses the recorded
healthy release and local receipt without calling GitHub. For the initial
release, use a commit containing the Phase 3 CI checks.

```text
node scripts/Beta-Watchdog.cjs pause <app root>
node scripts/Beta-Release.cjs deploy <app root> <full SHA or main>
node scripts/Beta-Release.cjs status <app root>
```

Keep the release console open until `BETA RELEASE HEALTHY`. A candidate that
fails startup is stopped before rollback is attempted. Stop the foreground
controller with Ctrl+C or the beta `stop` command in a second terminal.
To roll back, pause the watchdog, wait for the beta controller to be offline,
then run `node scripts/Beta-Release.cjs rollback <app root>`. Rollback retains
additive schema changes and verifies the selected checkout against the ledger.
The release controller never runs migrations. Stop the beta app and database,
migrate under the database account with the approved provisioning tool, then
restart the beta database before the application deployment.

Start the supervisor using `node scripts/Beta-Watchdog.cjs run <app root>`.
Use `pause` to stop the managed app, `status` for the private heartbeat,
`resume` to adopt the last approved release, and `stop` while paused to
retire the supervisor. `Beta-Release.cjs restart <app root>` asks a running,
unpaused beta watchdog to restart its recorded child. The same supervisor
bounds its restart attempts and stops unhealthy app children after repeated
private IPC failures. Each managed child waits for acknowledgment on its
parent's private channel before startup. Keep operator and service output
private.

Persistent state is under `Deployment`, `Releases`, and `Watchdog`. Runtime
event logs are in the application account's beta data directory. If a deploy
is interrupted, pause the watchdog, ensure the beta controller and app
listeners have stopped, then run `Beta-Release.cjs recover <app root>`.
The command archives eligible stale locks and clears the pending candidate.
It preserves the last healthy SHA. If the recovery gate itself is stale,
run `Beta-Release.cjs recover-gate <app root>` while paused and then repeat
`recover`. An ambiguous PID, incomplete checkout, or failed stop requires
manual inspection. Verify the owner is absent and preserve evidence. Never
remove arbitrary locks or use PID-based termination without verifying the
process belongs to beta.

## Windows launcher upgrades

With beta paused, install the reviewed `Launch-NitefallBetaWatchdog.cjs` in
`Watchdog/Runner`. Configure the beta scheduler action, if using one, to
launch that exact file with the approved `node.exe` under the app account,
using the runner directory as its working directory. This bootstrap step is
manual. Suspend automatic beta task launches before a runner upgrade.

Run `scripts/Update-NitefallBetaWatchdog.ps1 -BetaRoot <app root> -Node
<absolute node.exe> -Action Update` from the beta Control checkout. The tool
uses the shared checksummed upgrade journal, runner snapshots, and pinned
Windows process identity checks. It starts the candidate only to verify a
fresh paused heartbeat, then stops it. After interruption, keep beta paused
and use `-Action Recover` to finish installing the candidate or
`-Action Restore` to reinstall the checked backup. Restore the beta scheduler
only after the upgrade verification succeeds.

## Backup and restore

Run these under the backup account. A normal backup uses a consistent
read-only snapshot of the running beta database. The signed-in application
account and the beta backup account can run independently.

```text
node scripts/Beta-Backup.cjs backup <backup root> <PostgreSQL bin>
node scripts/Beta-Backup.cjs status <backup root>
node scripts/Beta-Backup.cjs restore-test <backup root> <PostgreSQL bin>
node scripts/Beta-Backup.cjs prune <backup root>
```

The restore drill checks the archive identity and SHA-256, verifies a private
copy of the archive, and restores that copy into a new
cluster on 55435 with a matching PostgreSQL major, and checks table counts
and key permissions. It never accepts a user-supplied database destination.
Prune requires a still-valid restore receipt, protects its source archive
and the two newest backups, and only removes verified archives older than
14 days. Preserve failed restore directories for inspection on the private
backup account. Set up any scheduled backup or service supervisor only after
operator approval and a successful manual restore drill.
