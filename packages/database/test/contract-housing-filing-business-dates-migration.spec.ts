import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { Client, type QueryResult } from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

const dir = path.join(__dirname, '../prisma/migrations');
const baseline = readFileSync(path.join(dir, '20261206100345_contract_housing_filings/migration.sql'), 'utf8');
const filing = 'contract_housing_filings';
const events = 'contract_housing_filing_events';
const accept = '2026-12-01';
const review = '2026-12-03';
const audit = '2026-12-06T02:05:00Z';
const [a, b] = [1, 2].map(() => ({ company: randomUUID(), contract: randomUUID() }));
const pending = (key = a) => [key.company, key.contract];
const acceptedCheck = 'housing_filings_accepted_on_check';
const reviewedCheck = 'housing_filings_final_reviewed_on_check';
const orderCheck = 'housing_filings_date_order_check';
const eventCheck = 'housing_filing_events_dates_check';
const eventOrderCheck = 'housing_filing_events_date_order_check';
const dateColumns = ['accepted_on', 'final_reviewed_on'];
const filingChecks = [acceptedCheck, orderCheck, reviewedCheck];
const eventChecks = [eventOrderCheck, eventCheck];
const constraintNames = [...filingChecks, ...eventChecks];

function candidate() {
  return readFileSync(path.join(dir, '20261206120000_contract_housing_filing_business_dates/migration.sql'), 'utf8');
}

const companyKey = `CREATE FUNCTION public.app_current_company_id() RETURNS uuid LANGUAGE SQL STABLE AS
  $$ SELECT nullif(current_setting('app.current_company_id', true), '')::uuid $$;`;
const insertFiling = `INSERT INTO ${filing} (company_id, contract_id) VALUES ($1, $2)`;
const insertEvent = `INSERT INTO ${events} (company_id, contract_id, from_status, to_status, accepted_on, final_reviewed_on, occurred_at)
  VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`;
const acceptExpr = `(status <> 'PENDING_ENTRY') = (accepted_on IS NOT NULL)`;
const reviewExpr = `(status IN ('FILED','FINAL_REJECTED')) = (final_reviewed_on IS NOT NULL)`;
const orderExpr = `final_reviewed_on IS NULL OR final_reviewed_on >= accepted_on`;
const eventExpr = `(to_status IN ('FILED','FINAL_REJECTED')) = (final_reviewed_on IS NOT NULL)`;

const acceptedDef = `CHECK ((status <> 'PENDING_ENTRY'::"ContractHousingFilingStatus") = (accepted_on IS NOT NULL))`;
const reviewedDef = (column: string) => `CHECK ((${column} = ANY (ARRAY['FILED'::"ContractHousingFilingStatus", 'FINAL_REJECTED'::"ContractHousingFilingStatus"])) = (final_reviewed_on IS NOT NULL))`;
const orderDef = `CHECK (${orderExpr})`;

const targetColumns = (name: string, generated = '') => dateColumns.map(column => ({
  column, type: 'date', required: name === events && column === 'accepted_on',
  generated: name === events && column === 'accepted_on' ? generated : '',
  hasDefault: name === events && column === 'accepted_on' && generated !== '', identity: '', dropped: false,
}));
// conkey follows expression reference order. Attnums are from migration A plus the two appended columns.
const targetChecks = (name: string) => name === filing ? [
  { name: acceptedCheck, valid: true, def: acceptedDef, key: [4, 9] },
  { name: orderCheck, valid: true, def: orderDef, key: [10, 9] },
  { name: reviewedCheck, valid: true, def: reviewedDef('status'), key: [4, 10] },
] : [
  { name: eventOrderCheck, valid: true, def: orderDef, key: [12, 11] },
  { name: eventCheck, valid: true, def: reviewedDef('to_status'), key: [5, 12] },
];

type Boundary = { name: string; oid: string; columns: ReturnType<typeof targetColumns>; checks: ReturnType<typeof targetChecks> }[];
const boundaryQuery = `SELECT coalesce(jsonb_agg(jsonb_build_object('name', c.relname, 'oid', c.oid::text,
  'columns', coalesce((SELECT jsonb_agg(jsonb_build_object('column', a.attname, 'type', format_type(a.atttypid,a.atttypmod),
    'required', a.attnotnull, 'generated', a.attgenerated, 'hasDefault', a.atthasdef, 'identity', a.attidentity,
    'dropped', a.attisdropped) ORDER BY a.attnum) FROM pg_attribute a WHERE a.attrelid=c.oid
    AND a.attname IN ('${dateColumns.join("','")}')), '[]'::jsonb),
  'checks', coalesce((SELECT jsonb_agg(jsonb_build_object('name', k.conname, 'valid', k.convalidated,
    'def', pg_get_constraintdef(k.oid,true), 'key', k.conkey) ORDER BY k.conname) FROM pg_constraint k
    WHERE k.conrelid=c.oid AND k.conname IN ('${constraintNames.join("','")}')), '[]'::jsonb)) ORDER BY c.relname), '[]'::jsonb)
  FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public'
    AND c.relname IN ('${filing}', '${events}')`;

function filingBoundaryProblem(actual: Boundary[number]): string | undefined {
  expect(actual.columns).toStrictEqual(targetColumns(filing));
  for (const expected of targetChecks(filing)) {
    const found = actual.checks.find(check => check.name === expected.name);
    if (!found) return `${expected.name} 缺项`;
    if (JSON.stringify([found.valid, found.key, found.def]) !== JSON.stringify([expected.valid, expected.key, expected.def])) {
      return `${expected.name} 定义不符：实际 ${JSON.stringify(found)}，期望 ${JSON.stringify(expected)}`;
    }
  }
  return undefined;
}

describe('住建备案业务日期迁移（真实 PostgreSQL）', () => {
  const suffix = randomUUID().replaceAll('-', '').slice(0, 16);
  const limited = `prj_limited_${suffix}`;
  const owner = `prj_role_owner_${suffix}`;
  const databases: string[] = [];
  let admin: Client;
  let db: Client;
  let url: URL;
  let notices: string[];
  let rolesReady = false;

  beforeAll(async () => {
    const connection = process.env.MIGRATOR_DATABASE_URL;
    if (!connection) throw new Error('需要指向隔离 PostgreSQL 的 MIGRATOR_DATABASE_URL');
    url = new URL(connection);
    admin = new Client({ connectionString: url.href });
    await admin.connect();
    expect((await admin.query(`SELECT rolsuper FROM pg_roles WHERE rolname = current_user`)).rows).toEqual([{ rolsuper: true }]);
    await admin.query(`BEGIN; CREATE ROLE ${owner} NOSUPERUSER NOINHERIT NOBYPASSRLS;
      CREATE ROLE ${limited} LOGIN NOSUPERUSER NOINHERIT BYPASSRLS; COMMIT;`);
    rolesReady = true;
  });

  afterAll(async () => {
    if (!admin) return;
    try {
      for (const name of databases) await admin.query(`DROP DATABASE ${name}`);
      if (rolesReady) await admin.query(`DROP ROLE ${limited}, ${owner}`);
    } finally { await admin.end(); }
  });

  beforeEach(async () => {
    // Real migration A; only its FK prerequisites are reduced to composite keys in this private database.
    const name = `test_496_${suffix}_${databases.length}`;
    await admin.query(`CREATE DATABASE ${name} TEMPLATE template0`);
    databases.push(name);
    const dbUrl = new URL(url);
    dbUrl.pathname = `/${name}`;
    db = new Client({ connectionString: dbUrl.href });
    await db.connect();
    notices = [];
    db.on('notice', notice => { if (notice.message) notices.push(notice.message); });
    await db.query(`CREATE TABLE contract_treaties (company_id uuid, id uuid, PRIMARY KEY (company_id, id));
      CREATE TABLE company_members (company_id uuid, user_id uuid, PRIMARY KEY (company_id, user_id));
      ${companyKey}`);
    await db.query(`INSERT INTO contract_treaties VALUES ($1,$2),($3,$4)`, [...pending(a), ...pending(b)]);
    await db.query(baseline);
    await db.query('SET client_min_messages = notice');
  });

  afterEach(async () => { await db?.end(); });

  function ddlNotices() { return notices.filter(message => message.startsWith('DDL_PROBE')); }
  async function observeDdl() {
    await db.query(`CREATE FUNCTION ddl_probe_start() RETURNS event_trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE WARNING 'DDL_PROBE start tag=%', TG_TAG; END $$;
      CREATE EVENT TRIGGER ddl_probe_start ON ddl_command_start EXECUTE FUNCTION ddl_probe_start();`);
    notices.length = 0;
  }

  async function catalog() {
    return (await db.query(`SELECT c.relname, c.relrowsecurity, c.relforcerowsecurity, c.relacl::text, c.relowner,
      (SELECT jsonb_agg(to_jsonb(a) ORDER BY a.attnum) FROM pg_attribute a WHERE a.attrelid=c.oid AND a.attnum>0) AS attrs,
      (SELECT jsonb_agg(to_jsonb(k) || jsonb_build_object('def',pg_get_constraintdef(k.oid,true)) ORDER BY k.conname)
        FROM pg_constraint k WHERE k.conrelid=c.oid) AS checks,
      (SELECT jsonb_agg(to_jsonb(p) ORDER BY p.polname) FROM pg_policy p WHERE p.polrelid=c.oid) AS policies
      FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relname=ANY($1::text[]) ORDER BY c.relname`,
    [[filing, events]])).rows;
  }

  async function rows() {
    return Promise.all([filing, events].map(async table => (await db.query(`SELECT to_jsonb(t) AS data, xmin::text, xmax::text
      FROM ${table} t ORDER BY t.id`)).rows));
  }

  async function snapshot() { return { structure: await catalog(), rows: await rows() }; }
  async function execute(sql = candidate()) {
    try { await db.query(sql); } catch (error) { await db.query('ROLLBACK'); throw error; }
  }

  async function structureIsComplete(generated = '') {
    const { rows: [result] } = await db.query<{ state: Boundary }>(`SELECT (${boundaryQuery}) AS state`);
    expect(result.state.map(({ name, columns, checks }) => ({ name, columns, checks }))).toStrictEqual(
      [events, filing].map(name => ({ name, columns: targetColumns(name, generated), checks: targetChecks(name) })),
    );
    expect((await db.query(`SELECT format_type(atttypid,atttypmod) AS type FROM pg_attribute
      WHERE attrelid=$1::regclass AND attname='occurred_at'`, [events])).rows).toEqual([{ type: 'timestamp(6) with time zone' }]);
  }

  async function legacyRoles(filingOwner: string, eventOwner: string) {
    await db.query(`ALTER TABLE ${filing} OWNER TO ${filingOwner}; ALTER TABLE ${events} OWNER TO ${eventOwner};
      GRANT USAGE ON SCHEMA public TO ${limited}, ${owner}; GRANT SELECT ON ${filing}, ${events} TO ${limited};`);
  }

  async function writeDateExamples(generated = false) {
    await db.query(`UPDATE ${filing} SET status='ENTERED', accepted_on=$3 WHERE company_id=$1 AND contract_id=$2`, [...pending(), accept]);
    const insert = generated ? `INSERT INTO ${events} (company_id, contract_id, from_status, to_status, final_reviewed_on, occurred_at)
      VALUES ($1, $2, $3, $4, $5, $6) RETURNING id` : insertEvent;
    const eventsById = [];
    for (const to of ['ENTERED', 'FILED']) {
      if (to === 'FILED') await db.query(`UPDATE ${filing} SET status='FILED', final_reviewed_on=$3, filed_at=$4
        WHERE company_id=$1 AND contract_id=$2`, [...pending(), review, audit]);
      const args = [...pending(), to === 'FILED' ? 'FINAL_REVIEW' : 'PENDING_ENTRY', to, accept,
        to === 'FILED' ? review : null, generated ? '2026-11-30T16:05:00Z' : audit];
      if (generated) args.splice(4, 1);
      const { rows } = await db.query<{ id: string }>(insert, args);
      eventsById.push(rows[0].id);
    }
    const [enterId, fileId] = eventsById;
    const readById = (id: string) => db.query(`SELECT accepted_on::text AS accepted, final_reviewed_on::text AS final FROM ${events} WHERE id=$1`, [id]);
    expect((await readById(enterId)).rows).toEqual([{ accepted: accept, final: null }]);
    expect((await readById(fileId)).rows).toEqual([{ accepted: accept, final: review }]);
    expect((await db.query(`SELECT accepted_on::text AS accepted, final_reviewed_on::text AS final FROM ${filing} WHERE company_id=$1`, [a.company])).rows)
      .toEqual([{ accepted: accept, final: review }]);
  }

  it('组 1/5：待录入可升级，四列可显式写入；观察器覆盖回滚、空 ALTER 与真实升级', async () => {
    await db.query(insertFiling, pending());
    const before = await snapshot();
    await observeDdl();
    await db.query(`BEGIN; ALTER TABLE ${filing} ADD COLUMN probe_col int; ROLLBACK;`);
    expect(ddlNotices()).toContain('DDL_PROBE start tag=ALTER TABLE');
    notices.length = 0;
    await db.query(`ALTER TABLE ${filing} ADD COLUMN IF NOT EXISTS filed_at timestamptz(6)`);
    expect(ddlNotices()).toContain('DDL_PROBE start tag=ALTER TABLE');
    notices.length = 0;
    await execute();
    expect(ddlNotices()).toContain('DDL_PROBE start tag=ALTER TABLE');
    await structureIsComplete();
    const after = await snapshot();
    expect(after.structure).toMatchObject(before.structure.map(({ relacl, relrowsecurity, relforcerowsecurity, policies }) => ({ relacl, relrowsecurity, relforcerowsecurity, policies })));
    const old = before.rows[0][0];
    expect(after.rows).toStrictEqual([[{ ...old, data: { ...old.data, accepted_on: null, final_reviewed_on: null } }], []]);
    await writeDateExamples();
    await db.query(insertFiling, pending(b));
    // Same effective listener and dataset for the zero-DDL/zero-write decision (group 6).
    const populated = await snapshot();
    notices.length = 0;
    await execute();
    expect(ddlNotices()).toEqual([]);
    expect(await snapshot()).toStrictEqual(populated);
    // A same-transaction delta avoids counting earlier writes still pending in this backend's stats.
    const countUpdates = `SELECT relname, n_tup_upd::int AS updates FROM pg_stat_xact_user_tables
      WHERE relname IN ('${filing}', '${events}') ORDER BY relname;`;
    const instrumented = candidate().replace('\nDO $migration$', `\n${countUpdates}\nDO $migration$`)
      .replace(/\nCOMMIT;\s*$/, `\n${countUpdates}\nCOMMIT;`);
    type UpdateCount = { relname: string; updates: number };
    const statementResults = await db.query<UpdateCount>(instrumented);
    const results: QueryResult<UpdateCount>[] = Array.isArray(statementResults) ? statementResults : [statementResults];
    const counts = results.filter(result => result.command === 'SELECT').map(result => result.rows);
    expect(counts).toHaveLength(2);
    expect(counts[0].map(row => row.relname)).toEqual([events, filing]);
    expect(counts[1]).toEqual(counts[0]);
    expect(ddlNotices()).toEqual([]);
    expect(await snapshot()).toStrictEqual(populated);
  });

  it('组 2：异构列计入部分结构，不补任何列或约束', async () => {
    await db.query(insertFiling, pending());
    await db.query(`ALTER TABLE ${events} ADD COLUMN final_reviewed_on varchar(10)`);
    await observeDdl();
    const before = await snapshot();
    await expect(execute()).rejects.toMatchObject({ message: expect.stringContaining('partial structure') });
    expect(ddlNotices()).toEqual([]);
    expect(await snapshot()).toStrictEqual(before);
  });

  it('组 3：合法完整结构中仅 events.accepted_on 为生成列，重放点名拒绝', async () => {
    await db.query(insertFiling, pending());
    await db.query(insertFiling, pending(b));
    await db.query(`ALTER TABLE ${filing} ADD COLUMN accepted_on date, ADD COLUMN final_reviewed_on date,
      ADD CONSTRAINT ${acceptedCheck} CHECK (${acceptExpr}), ADD CONSTRAINT ${reviewedCheck} CHECK (${reviewExpr}),
      ADD CONSTRAINT ${orderCheck} CHECK (${orderExpr});
      ALTER TABLE ${events} ADD COLUMN accepted_on date GENERATED ALWAYS AS ((occurred_at AT TIME ZONE 'Asia/Shanghai')::date) STORED NOT NULL,
      ADD COLUMN final_reviewed_on date, ADD CONSTRAINT ${eventCheck} CHECK (${eventExpr}), ADD CONSTRAINT ${eventOrderCheck} CHECK (${orderExpr});`);
    await structureIsComplete('s');
    await writeDateExamples(true);
    await observeDdl();
    const before = await snapshot();
    await expect(execute()).rejects.toMatchObject({ message: expect.stringContaining(`${events}.accepted_on is generated and cannot be written`) });
    expect(ddlNotices()).toEqual([]);
    expect(await snapshot()).toStrictEqual(before);
  });

  const lastFilingCheck = `,\n    ADD CONSTRAINT ${orderCheck} CHECK (${orderExpr})`;
  const weakOrderExpr = 'final_reviewed_on IS NULL OR final_reviewed_on >= accepted_on OR accepted_on IS NOT NULL';

  it.each(['正例', 'N1 缺项', 'N2 定义不符'] as const)('组 4 %s：在 events 首个 ALTER 的 42501 前捕获边界并验证整笔回滚', async test => {
    await db.query(insertFiling, pending());
    await legacyRoles(limited, owner);
    await db.query(`GRANT INSERT, UPDATE ON ${filing} TO ${limited}`);
    const { rows: [identity] } = await db.query<{ admin_name: string; superuser: boolean }>(`SELECT current_user AS admin_name,
      rolsuper AS superuser FROM pg_roles WHERE rolname=current_user`);
    expect(identity.superuser).toBe(true);
    const { rows: [privileges] } = await db.query(`SELECT r.rolbypassrls, r.rolsuper, r.rolinherit, r.rolcanlogin,
      pg_has_role(r.oid,$2::regrole,'MEMBER') AS member_of_owner, pg_has_role(r.oid,current_user::regrole,'MEMBER') AS member_of_admin,
      has_table_privilege(r.oid,'public.${filing}','SELECT') AS read_filing,
      has_table_privilege(r.oid,'public.${events}','SELECT') AS read_events,
      has_table_privilege(r.oid,'public.${filing}','INSERT') AS insert_filing,
      has_table_privilege(r.oid,'public.${filing}','UPDATE') AS update_filing,
      has_table_privilege(r.oid,'public.${events}','INSERT') AS insert_events,
      has_table_privilege(r.oid,'public.${events}','UPDATE') AS update_events
      FROM pg_roles r WHERE r.rolname=$1`, [limited, owner]);
    expect(privileges).toEqual({ rolbypassrls: true, rolsuper: false, rolinherit: false, rolcanlogin: true,
      member_of_owner: false, member_of_admin: false, read_filing: true, read_events: true,
      insert_filing: true, update_filing: true, insert_events: false, update_events: false });
    const readOwners = async () => (await db.query(`SELECT relname, pg_get_userbyid(relowner) AS owner
      FROM pg_class WHERE oid IN ('public.${filing}'::regclass, 'public.${events}'::regclass) ORDER BY relname`)).rows;
    const expectedOwners = [{ relname: events, owner }, { relname: filing, owner: limited }];
    expect(await readOwners()).toEqual(expectedOwners);
    const before = await snapshot();
    expect(before.rows[0]).toHaveLength(1);
    expect(before.rows[0][0].data.status).toBe('PENDING_ENTRY');
    expect(before.rows[1]).toHaveLength(0);

    await db.query(`CREATE FUNCTION public.probe_boundary_start() RETURNS event_trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE NOTICE 'DDL_START tag=% state=%', TG_TAG, (${boundaryQuery}); END $$;
      CREATE FUNCTION public.probe_boundary_end() RETURNS event_trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE NOTICE 'DDL_END tag=% objects=%', TG_TAG,
        (SELECT coalesce(jsonb_agg(jsonb_build_array(object_type,object_identity)), '[]'::jsonb)
         FROM pg_event_trigger_ddl_commands()); END $$;
      CREATE EVENT TRIGGER probe_boundary_start ON ddl_command_start EXECUTE FUNCTION public.probe_boundary_start();
      CREATE EVENT TRIGGER probe_boundary_end ON ddl_command_end EXECUTE FUNCTION public.probe_boundary_end();
      CREATE TEMP TABLE boundary_calibration (id int);
      GRANT USAGE ON SCHEMA public TO ${limited};`);
    notices.length = 0;
    await db.query(`ALTER TABLE boundary_calibration ADD COLUMN probe_value int;
      ALTER TABLE boundary_calibration ADD CONSTRAINT probe_value_positive CHECK (probe_value > 0);`);
    expect(notices.map(message => message.split(' ').slice(0, 2).join(' '))).toEqual([
      'DDL_START tag=ALTER', 'DDL_END tag=ALTER', 'DDL_START tag=ALTER', 'DDL_END tag=ALTER',
    ]);
    const calibration = notices.filter(message => message.startsWith('DDL_END tag=ALTER TABLE objects='));
    expect(calibration).toHaveLength(2);
    for (const message of calibration) expect(JSON.parse(message.slice(message.indexOf('objects=') + 8))).not.toHaveLength(0);
    console.info(`组 4 ${test} 观察器自校准`, calibration);

    const fullSql = candidate();
    expect(fullSql.startsWith('BEGIN;')).toBe(true);
    expect(fullSql.split(lastFilingCheck)).toHaveLength(2);
    // Keep the real migration unchanged except for the single, named test mutation.
    const body = fullSql.slice('BEGIN;'.length);
    const sql = test === '正例' ? body : body.replace(lastFilingCheck, test === 'N1 缺项' ? ''
      : `,\n    ADD CONSTRAINT ${orderCheck} CHECK (${weakOrderExpr})`);
    notices.length = 0;
    await db.query(`SET ROLE ${limited}; BEGIN;`);
    let start: Boundary;
    let trace: string[];
    try {
      const { rows: [result] } = await db.query<{ state: Boundary }>(`SELECT (${boundaryQuery}) AS state`);
      start = result.state;
      expect(start.map(({ name, columns, checks }) => ({ name, columns, checks }))).toStrictEqual(
        [events, filing].map(name => ({ name, columns: [], checks: [] })),
      );
      await expect(execute(sql)).rejects.toMatchObject({
        code: '42501', message: `must be owner of table ${events}`,
      });
      trace = [...notices];
    } finally {
      await db.query('ROLLBACK; RESET ROLE;');
    }
    expect(trace[0]).toBe('filing_precheck total=1 blocked=0');
    const commands = trace.slice(1);
    expect(commands.length).toBeGreaterThanOrEqual(3);
    const startPrefix = 'DDL_START tag=ALTER TABLE state=';
    const endPrefix = 'DDL_END tag=ALTER TABLE objects=';
    for (const [index, notice] of commands.entries()) {
      expect(notice.startsWith(index % 2 === 0 ? startPrefix : endPrefix)).toBe(true);
    }
    // The failed events ALTER has a START but no END. An END for a successful subcommand is not object identity evidence.
    const last = commands.at(-1);
    if (!last?.startsWith(startPrefix)) throw new Error('42501 前缺少 events ALTER 的 START 快照');
    expect(JSON.parse(commands[0].slice(startPrefix.length))).toStrictEqual(start);
    const [eventsAtBoundary, filingsAtBoundary]: Boundary = JSON.parse(last.slice(startPrefix.length));
    expect(eventsAtBoundary).toStrictEqual(start[0]);
    expect({ name: filingsAtBoundary.name, oid: filingsAtBoundary.oid }).toStrictEqual({ name: filing, oid: start[1].oid });
    const problem = filingBoundaryProblem(filingsAtBoundary);
    if (test === 'N1 缺项') {
      expect(filingsAtBoundary.checks).toStrictEqual(targetChecks(filing).filter(check => check.name !== orderCheck));
      expect(problem).toBe(`${orderCheck} 缺项`);
    } else if (test === 'N2 定义不符') {
      expect(filingsAtBoundary.checks).toStrictEqual(targetChecks(filing).map(check => check.name === orderCheck
        ? { ...check, def: `CHECK (${weakOrderExpr})` } : check));
      expect(problem).toMatch(new RegExp(`^${orderCheck} 定义不符`));
    } else {
      expect(problem).toBeUndefined();
      expect(filingsAtBoundary.checks).toStrictEqual(targetChecks(filing));
    }
    console.info(`组 4 ${test}：${events} 首个 ALTER 42501；${problem ?? '边界五项齐备'}`, trace);
    expect(await snapshot()).toStrictEqual(before);
    if (test === '正例') {
      expect((await db.query(`SELECT current_user AS name, rolsuper FROM pg_roles WHERE rolname=current_user`)).rows)
        .toStrictEqual([{ name: identity.admin_name, rolsuper: true }]);
      expect(await readOwners()).toStrictEqual(expectedOwners);
      await execute();
      await structureIsComplete();
      expect(await readOwners()).toStrictEqual(expectedOwners);
      const after = await snapshot();
      const old = before.rows[0][0];
      expect(after.rows).toStrictEqual([[{ ...old, data: { ...old.data, accepted_on: null, final_reviewed_on: null } }], []]);
    }
  });

  it('组 7：拒绝弱化 CHECK；缺少约束也不在重放时补建', async () => {
    await execute();
    await db.query(`ALTER TABLE ${events} DROP CONSTRAINT ${eventCheck}, ADD CONSTRAINT ${eventCheck} CHECK (true)`);
    await observeDdl();
    const weakened = await snapshot();
    await expect(execute()).rejects.toMatchObject({ message: expect.stringContaining(eventCheck) });
    expect(ddlNotices()).toEqual([]);
    expect(await snapshot()).toStrictEqual(weakened);
    await db.query(`ALTER TABLE ${events} DROP CONSTRAINT ${eventCheck}`);
    const missing = await snapshot();
    notices.length = 0;
    await expect(execute()).rejects.toMatchObject({ message: expect.stringContaining(eventCheck) });
    expect(ddlNotices()).toEqual([]);
    expect(await snapshot()).toStrictEqual(missing);
  });

  it('组 8：FORCE RLS 普通 owner 报 42501；同角色 BYPASSRLS 后看到他企旧行而拒绝', async () => {
    await db.query(`INSERT INTO ${filing}(company_id,contract_id,status,filed_at) VALUES ($1,$2,'FILED',$3)`, [...pending(b), audit]);
    await legacyRoles(owner, owner);
    await observeDdl();
    const before = await snapshot();
    expect(before.rows[0]).toHaveLength(1);
    for (const bypass of [false, true]) {
      if (bypass) await db.query(`ALTER ROLE ${owner} BYPASSRLS`);
      notices.length = 0;
      await db.query(`SET ROLE ${owner}`);
      try {
        await db.query(`SELECT set_config('app.current_company_id',$1,false)`, [a.company]);
        expect((await db.query(`SELECT company_id FROM ${filing}`)).rows).toEqual(bypass ? [{ company_id: b.company }] : []);
        await expect(execute()).rejects.toMatchObject(bypass
          ? { code: 'P0001', message: expect.stringContaining('legacy data') }
          : { code: '42501', message: expect.stringContaining('row-level security') });
      } finally { await db.query('RESET ROLE'); }
      expect(ddlNotices()).toEqual([]);
      if (bypass) expect(notices).toContain('filing_precheck total=1 blocked=1');
      expect(await snapshot()).toStrictEqual(before);
    }
  });

  it.each(['ENTERED', 'FINAL_REVIEW', 'FILED', 'FINAL_REJECTED'])('拒绝无法推算历史日期的旧 %s 行', async status => {
    await db.query(`INSERT INTO ${filing}(company_id,contract_id,status,filed_at) VALUES ($1,$2,$3,$4)`,
      [...pending(), status, status === 'FILED' ? audit : null]);
    await observeDdl();
    const before = await snapshot();
    await expect(execute()).rejects.toMatchObject({ message: expect.stringContaining('legacy data') });
    expect(ddlNotices()).toEqual([]);
    expect(await snapshot()).toStrictEqual(before);
  });

  it('待升级旧流水即使父行待录入也必须拒绝', async () => {
    await db.query(insertFiling, pending());
    await db.query(`INSERT INTO ${events}(company_id,contract_id,from_status,to_status) VALUES ($1,$2,'PENDING_ENTRY','ENTERED')`, pending());
    const before = await snapshot();
    await expect(execute()).rejects.toMatchObject({ message: expect.stringContaining('legacy data') });
    expect(await snapshot()).toStrictEqual(before);
  });

  it('直连验五状态日期 CHECK 与事件日期顺序，不依赖应用校验', async () => {
    await execute();
    await db.query(insertFiling, pending());
    const update = (set: string) => db.query(`UPDATE ${filing} SET ${set} WHERE company_id=$1 AND contract_id=$2`, pending());
    const expectCheck = (change: string, constraint: string) => expect(update(change)).rejects.toMatchObject({ code: '23514', constraint });
    expect((await update('accepted_on=NULL, final_reviewed_on=NULL')).rowCount).toBe(1);
    await expectCheck(`accepted_on='${accept}'`, acceptedCheck);
    await expectCheck(`final_reviewed_on='${review}'`, reviewedCheck);
    await expectCheck("status='ENTERED'", acceptedCheck);
    await expectCheck(`status='ENTERED',accepted_on='${accept}',final_reviewed_on='${review}'`, reviewedCheck);
    expect((await update(`status='FILED',accepted_on='${accept}',final_reviewed_on='${review}',filed_at='${audit}'`)).rowCount).toBe(1);
    await expectCheck('final_reviewed_on=NULL', reviewedCheck);
    await expectCheck("status='FINAL_REJECTED',final_reviewed_on=NULL", reviewedCheck);
    await expectCheck(`final_reviewed_on='2026-11-30'`, orderCheck);
    expect((await update('status=\'FINAL_REVIEW\',final_reviewed_on=NULL,filed_at=NULL')).rowCount).toBe(1);
    const event = (to: string, final: string | null, accepted: string | null = accept, from = 'FINAL_REVIEW') =>
      db.query(insertEvent, [...pending(), from, to, accepted, final, audit]);
    await expect(event('FILED', null)).rejects.toMatchObject({ code: '23514', constraint: eventCheck });
    await expect(event('ENTERED', review)).rejects.toMatchObject({ code: '23514', constraint: eventCheck });
    await expect(event('FINAL_REJECTED', '2026-11-30')).rejects.toMatchObject({ code: '23514', constraint: eventOrderCheck });
    await expect(event('ENTERED', null, null)).rejects.toMatchObject({ code: '23502', column: 'accepted_on' });
    for (const [from, to, final] of [
      ['PENDING_ENTRY', 'ENTERED', null], ['ENTERED', 'FINAL_REVIEW', null], ['FINAL_REVIEW', 'FILED', review],
      ['FINAL_REVIEW', 'FINAL_REJECTED', review], ['FINAL_REJECTED', 'FINAL_REJECTED', review], ['FINAL_REJECTED', 'ENTERED', null],
    ]) {
      if (!from || !to) throw new Error('缺少事件状态夹具');
      expect((await event(to, final, accept, from)).rowCount).toBe(1);
    }
  });
});
