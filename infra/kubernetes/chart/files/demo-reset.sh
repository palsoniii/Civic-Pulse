# Empties every table and fills in the demo data. Run by templates/demo.yaml, never on a site with real data.
set -eu
# A new pod is refused for a moment, until the network rules know it
for _ in $(seq 30); do pg_isready -q -h postgres -U postgres && break; sleep 1; done
q() { psql -v ON_ERROR_STOP=1 -h postgres -U postgres -q "$@"; }

# bcrypt, as user-service expects it. In the database "postgres", so that no service gets the extension
q -d postgres -c 'CREATE EXTENSION IF NOT EXISTS pgcrypto'
hash() { printf '%s' "SELECT crypt(:'password', gen_salt('bf', 10))" | q -d postgres -At -v password="$1"; }
citizen="$(hash "$CITIZEN_PASSWORD")"
admin="$(hash "$ADMIN_PASSWORD")"

# The first statements of each transaction. Prisma's own list of migrations stays
empty="SELECT 'TRUNCATE ' || string_agg(format('%I', tablename), ', ') FROM pg_tables WHERE schemaname = 'public' AND tablename <> '_prisma_migrations' \\gexec"

q -1 -d users_db -v citizen="$citizen" -v admin="$admin" -v citizen_email="$CITIZEN_EMAIL" -v admin_email="$ADMIN_EMAIL" <<SQL
$empty
INSERT INTO "User" (id, email, "passwordHash", role, "updatedAt") VALUES
  ('00000000-0000-4000-8000-000000000001', :'citizen_email', :'citizen', 'CITIZEN', now()),
  ('00000000-0000-4000-8000-000000000002', :'admin_email', :'admin', 'ADMIN', now());
SQL

q -1 -d notifications_db -v citizen_email="$CITIZEN_EMAIL" -v admin_email="$ADMIN_EMAIL" <<SQL
$empty
INSERT INTO "Contact" ("userId", email, "updatedAt") VALUES
  ('00000000-0000-4000-8000-000000000001', :'citizen_email', now()),
  ('00000000-0000-4000-8000-000000000002', :'admin_email', now());
SQL

q -1 -d media_db <<SQL
$empty
SQL

# number, category, priority, status, hours ago, department, place, text
demo="CREATE TEMP TABLE demo (n int, category text, priority text, status text, hours int, department text, lat float, lng float, address text, description text);
INSERT INTO demo VALUES
  (1, 'POTHOLE', 'HIGH', 'IN_PROGRESS', 30, 'Roads & Infrastructure', 19.076, 72.877, 'MG Road, Mumbai', 'Large pothole on MG Road damages cars'),
  (2, 'WATER_LEAK', 'CRITICAL', 'IN_PROGRESS', 6, 'Water Supply', 19.082, 72.881, 'Sector 4, Mumbai', 'Burst water main floods the street near Sector 4'),
  (3, 'STREETLIGHT', 'MEDIUM', 'IN_PROGRESS', 80, 'Street Lighting', 19.071, 72.869, 'Hill Road, Mumbai', 'Three streetlights in a row are out on Hill Road'),
  (4, 'GARBAGE', 'LOW', 'RESOLVED', 130, 'Waste Management', 19.065, 72.862, 'Community centre, Mumbai', 'Bins overflow outside the community centre'),
  (5, 'POTHOLE', 'MEDIUM', 'OPEN', 3, NULL, 19.079, 72.874, 'Station Road, Mumbai', 'Broken paving at the bus stop on Station Road'),
  (6, 'GARBAGE', 'MEDIUM', 'OPEN', 12, NULL, 19.068, 72.871, 'City park, Mumbai', 'Rubbish dumped next to the park entrance'),
  (7, 'OTHER', 'LOW', 'CLOSED', 200, 'Roads & Infrastructure', 19.073, 72.866, 'School Lane, Mumbai', 'Faded road crossing in front of the school'),
  (8, 'STREETLIGHT', 'HIGH', 'OPEN', 1, NULL, 19.084, 72.879, 'Station underpass, Mumbai', 'Dark underpass, all lights are off');
CREATE TEMP VIEW steps AS SELECT demo.n, s.* FROM demo, (VALUES
  (1, 'OPEN', 'OPEN'), (2, 'OPEN', 'IN_PROGRESS'), (3, 'IN_PROGRESS', 'RESOLVED'), (4, 'RESOLVED', 'CLOSED')) s(step, before, after)
  WHERE s.step <= array_position(ARRAY['OPEN', 'IN_PROGRESS', 'RESOLVED', 'CLOSED'], demo.status);"
id="'00000000-0000-4000-8000-00000000010' || n"

q -1 -d complaints_db <<SQL
$empty
$demo
INSERT INTO "Complaint" (id, "reporterId", category, description, lat, lng, address, status, priority, "createdAt", "updatedAt")
  SELECT $id, '00000000-0000-4000-8000-000000000001', category::"Category", description, lat, lng, address, status::"ComplaintStatus",
    priority::"Priority", now() - hours * interval '1 hour', now() - hours * interval '1 hour' FROM demo;
INSERT INTO "StatusHistory" (id, "complaintId", "fromStatus", "toStatus", "changedBy", "changedAt")
  SELECT gen_random_uuid()::text, $id, before::"ComplaintStatus", after::"ComplaintStatus",
    '00000000-0000-4000-8000-00000000000' || CASE step WHEN 1 THEN 1 ELSE 2 END,
    now() - demo.hours * interval '1 hour' + (step - 1) * interval '10 minutes' FROM steps JOIN demo USING (n);
SQL

q -1 -d admin_db <<SQL
$empty
$demo
INSERT INTO "Department" (id, name, zone, "contactEmail")
  SELECT gen_random_uuid()::text, name, 'City-Wide', 'department@demo.example'
  FROM (SELECT DISTINCT department AS name FROM demo WHERE department IS NOT NULL) d;
INSERT INTO "SlaRule" (id, category, priority, "resolutionHours")
  SELECT gen_random_uuid()::text, c, p, h FROM unnest(ARRAY['POTHOLE', 'GARBAGE', 'WATER_LEAK', 'STREETLIGHT', 'OTHER']) c,
    (VALUES ('LOW', 120), ('MEDIUM', 72), ('HIGH', 24), ('CRITICAL', 4)) r(p, h);
INSERT INTO "ComplaintView" (id, "reporterId", category, priority, status, "createdAt", "updatedAt")
  SELECT $id, '00000000-0000-4000-8000-000000000001', category, priority, status,
    now() - hours * interval '1 hour', now() - hours * interval '1 hour' FROM demo;
INSERT INTO "Assignment" (id, "complaintId", "departmentId", "assignedBy", "assignedAt")
  SELECT gen_random_uuid()::text, $id, d.id, '00000000-0000-4000-8000-000000000002', now() - hours * interval '1 hour'
  FROM demo JOIN "Department" d ON d.name = demo.department;
SQL

# Photos last: no complaint shows them any more
find /photos -mindepth 2 -delete
echo "The demo data is back"
