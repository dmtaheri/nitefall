# Hosted beta database provisioning

Use this procedure only after approval to provision beta. The provisioning
tool uses PostgreSQL 16–19 and the existing Node.js and `pg` dependencies.
Its CLI fixes the database endpoint at `127.0.0.1:55433`. It starts a temporary
instance of the new cluster for setup or migration and shuts that instance
down before reporting success. It refuses to take over a running cluster.

## Operator setup

- Use a separate, non-administrative Windows account for beta PostgreSQL and
  provisioning, such as `NitefallBetaDb`. Use a different account for the beta
  Node process and a third account if automated backups are introduced. Give
  these accounts no group membership that grants access to development or
  production resources. Reserve service logon rights for accounts running a
  service. Run the provisioner under the beta database identity.
- Create an empty, local NTFS directory named exactly `Nitefall-Beta` in the
  beta database account's private location. Protect its DACL, remove inherited
  broad grants, and grant the provisioning account and SYSTEM inheritable
  access. The tool also permits the local Administrators identity. Inspect
  the effective permissions on the root, its ancestors and children. Separate
  beta, production and development trees. Avoid junctions, file shares and
  links.
- Keep the database tree, bootstrap and migration credentials, and generated
  archives private to the beta database account and approved operators.
  Transfer only `Secrets/application.env` through a private file transfer to
  the beta app account's private configuration directory. Add its separately
  supplied beta Access, invitation, and TURN configuration there. Protect the
  app's runtime `Nitefall-Beta` directory in its own user profile. For any
  separate backup job, grant access only to the copy of `Secrets/backup.env`
  and that job's archive directory. Use the beta admin password only for the
  local beta dashboard.
- Verify effective access as the actual database, app, and backup identities
  before installing services. Each must be denied access to production and
  development configuration, credentials, deployment state, database files,
  backups, and service controls. Check the reverse boundary too. Windows
  administrators and SYSTEM are trusted host administrators.
- Verify those accounts can read only the beta configuration files they need
  and write only their own data, runtime state, or archive location. Verify
  access using harmless sentinel files with the same inherited permissions.
  The provisioner checks the database root, its working directories, and its
  credential files. It cannot verify effective access under other accounts.
- On Ubuntu ARM64 use separate unprivileged OS identities, private directories
  owned by the corresponding identity with mode `0700`, and credentials with
  mode `0600`. Use the distribution's PostgreSQL binaries for the chosen
  major, for example `/usr/lib/postgresql/16/bin` for PostgreSQL 16. Keep
  the PostgreSQL data private to the database account. The same Node CLI
  supports both hosts.

## Provisioning and migrations

From the approved checkout, run these from the beta database account after
creating its protected root. Substitute the actual beta database root and
installed PostgreSQL bin path.

```powershell
$BetaRoot = Join-Path $env:LOCALAPPDATA 'Nitefall-Beta'
$PgBin = 'C:\Program Files\PostgreSQL\19\bin'
$Release = (git rev-parse HEAD).Trim()
node scripts/Provision-NitefallBeta.cjs status $BetaRoot
node scripts/Provision-NitefallBeta.cjs provision $BetaRoot $PgBin $Release --approve-beta
node scripts/Provision-NitefallBeta.cjs status $BetaRoot
```

- `PostgreSQL/data` contains the new cluster. The PostgreSQL bootstrap account
  and marker are verified against the generated cluster identity, local data
  directory and loopback endpoint before schema writes. The bootstrap starts
  with the project's empty baseline and applies its additive migration plan.
- `Secrets` contains unique credentials for the restricted application,
  moderator, backup, and migration roles, a dashboard password, and the
  beta-only PostgreSQL bootstrap password. The migration login owns the
  application tables and ledger so it can apply DDL. The bootstrap login
  retains the environment marker and the data-directory attestation function.
  A separate non-login role owns the existing session cleanup function. The
  backup login has read access needed to dump the beta schema and no data
  write grants. Keep the bootstrap password as a protected recovery credential.
- `Backups` contains private pre-migration dumps, their SHA-256 checksums,
  and beta manifests. The tool checks the dump's table-of-contents and records
  it before applying transactional DDL. Set a backup retention policy before
  relying on these archives operationally.
- For a later approved migration, first arrange a beta-only maintenance window
  and ensure the beta Node process and beta database are stopped. Run
  `node scripts/Provision-NitefallBeta.cjs migrate <absolute-beta-root> <absolute-pg-bin> <checkout-sha> --approve-beta`.
  The tool verifies the local cluster seal and the migration login's database
  identity, then checks the existing migration ledger and acquires its advisory
  lock. A repeat with the same plan is a no-op. Code rollback retains
  compatible additive migrations. The CLI validates the selected local
  checkout and migration sources. Release approval and GitHub verification
  belong to the later beta deployment lifecycle.

## Interrupted provisioning

The completion record is published only after database setup, initial
migrations and verified shutdown. Existing content or an operation lock
blocks provisioning. `status` reports the local record and does not contact
PostgreSQL. A failed migration on a completed cluster can be retried after its
cause has been corrected and the verified beta cluster has stopped.

After an interrupted provisioning run, keep the incomplete tree private.
Check for a live provisioner and verify any recorded postmaster against its
executable, data directory, process start time and port. Stop only a verified
beta postmaster. If the tree was never released to any service and has no
completion record, preserve the entire tree under a quarantined private name,
then create a new empty protected root at the approved path. Treat any
completion record or uncertainty as a recovery case for the operator.
Never relabel a database, remove a PID file to bypass a check, reuse partial
credentials, or import production or development data.

For a stale operation lock on a completed cluster, use a beta maintenance
window and first verify that no provisioning process, scheduled action, or
beta postmaster still owns the operation. Quarantine the empty lock directory
only after those checks, then rerun the approved migration. Keep any leftover
startup logs or temporary password files under the beta database account's
private directory while investigating or disposing of them.

## Backup restore drill

Choose a completed beta archive and compare its SHA-256 digest with both the
checksum sidecar and the beta manifest. Verify that the manifest identifies
the exact archive, the beta environment, and source port `55433`. List the
archive with `pg_restore --list`, then restore into an empty database on a
new disposable PostgreSQL instance with an independently verified data
directory and a separate loopback port. Verify the destination directly
before restoring. For the drill, use `pg_restore --exit-on-error
--single-transaction --no-owner --no-privileges` with explicit destination
connection parameters. Use the disposable instance's own credentials.

Check the restored environment marker and schema. Verify the migration ledger
if the archive includes it, and compare table row counts with independently
recorded expectations if available. The manifest records identity and checksum.
Before using a restored instance for beta traffic, restore and verify role
grants and object owners, including the non-login cleanup function owner.
