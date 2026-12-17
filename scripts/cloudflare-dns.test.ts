import assert from 'node:assert/strict';
import test from 'node:test';
import {
  CloudflareClient,
  type CloudflareDnsRecord,
} from '../server/cloudflare/cloudflareClient.ts';
import { resolveCloudflareConfig } from '../server/cloudflare/config.ts';
import {
  findManagedRecord,
  reconcileCnameRecord,
  validateCustomerHostname,
} from '../server/cloudflare/cloudflareDnsService.ts';
import {
  selectTotalumCnameTarget,
  verifyDomainReadiness,
  type ReadinessDeps,
  type TotalumDomainStatusPayload,
} from '../server/cloudflare/cloudflareDnsVerification.ts';
import { CloudflareDnsAutomation } from '../server/cloudflare/cloudflareDnsAutomation.ts';
import {
  TotalumHostingRepositoryError,
  type HostingDnsOperationRecord,
  type TotalumDomainRecord,
} from '../server/totalumHosting/totalumHostingRepository.ts';

/**
 * Mocked Cloudflare DNS tests for Totalum-backed customer subdomains.
 * No real Cloudflare zone is touched. The fake fetch records every request,
 * proving unsafe records (MX, TXT, root, unmanaged CNAME) are never written or deleted.
 */

const ZONE_ID = 'zone-test-id';
const TOKEN = 'cf-token-for-tests-0123456789abcdef';
const HOST = 'mavtube.sites.mavly.xyz';
const TARGET = 'cname.totalum-hosting.com';
const PROJECT = 'mavtube-proj';

function config(overrides: Record<string, string> = {}) {
  return resolveCloudflareConfig({
    CLOUDFLARE_DNS_AUTOMATION_ENABLED: 'true',
    CLOUDFLARE_API_TOKEN: TOKEN,
    CLOUDFLARE_ZONE_ID: ZONE_ID,
    ...overrides,
  });
}

function record(
  partial: Partial<CloudflareDnsRecord> & { id: string }
): CloudflareDnsRecord {
  return {
    type: 'CNAME',
    name: HOST,
    content: TARGET,
    proxied: false,
    ttl: 1,
    comment: `Managed by Mavly - project ${PROJECT}`,
    ...partial,
  };
}

interface FakeState {
  records: CloudflareDnsRecord[];
  created: number;
  updated: string[];
  deleted: string[];
  tokenStatus?: number;
  zoneStatus?: number;
  createStatus?: number;
  nextId: number;
}

function fakeClient(state: FakeState, cfg = config()) {
  const calls: Array<{ method: string; url: string; body: unknown }> = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = String(input);
    const method = String(init?.method ?? 'GET');
    const bodyText = typeof init?.body === 'string' ? init.body : undefined;
    calls.push({ method, url, body: bodyText ? JSON.parse(bodyText) : null });
    const ok = (data: unknown, status = 200) =>
      new Response(JSON.stringify({ success: true, result: data }), {
        status,
        headers: { 'Content-Type': 'application/json' },
      });
    const fail = (status: number, message: string) =>
      new Response(
        JSON.stringify({ success: false, errors: [{ code: status, message }] }),
        {
          status,
          headers: { 'Content-Type': 'application/json' },
        }
      );

    if (url.includes('/user/tokens/verify')) {
      return state.tokenStatus && state.tokenStatus >= 400
        ? fail(state.tokenStatus, 'bad token')
        : ok({ status: 'active' });
    }
    if (url.endsWith(`/zones/${ZONE_ID}`)) {
      return state.zoneStatus && state.zoneStatus >= 400
        ? fail(state.zoneStatus, 'zone down')
        : ok({ id: ZONE_ID, name: 'mavly.xyz' });
    }
    if (url.includes('/dns_records') && method === 'GET') {
      return ok(state.records);
    }
    if (url.includes('/dns_records') && method === 'POST') {
      if (state.createStatus && state.createStatus >= 400) {
        return fail(state.createStatus, 'create failed');
      }
      const body = JSON.parse(bodyText ?? '{}') as Partial<CloudflareDnsRecord>;
      state.nextId += 1;
      const created = record({
        id: `rec-${state.nextId}`,
        ...body,
        comment: body.comment ?? '',
      });
      state.records.push(created);
      state.created += 1;
      return ok(created, 201);
    }
    const match = url.match(/\/dns_records\/([^/?]+)/);
    if (match && method === 'PATCH') {
      const id = match[1];
      const body = JSON.parse(bodyText ?? '{}') as Partial<CloudflareDnsRecord>;
      const idx = state.records.findIndex((r) => r.id === id);
      if (idx < 0) return fail(404, 'not found');
      state.records[idx] = { ...state.records[idx], ...body, id };
      state.updated.push(id);
      return ok(state.records[idx]);
    }
    if (match && method === 'DELETE') {
      const id = match[1];
      const idx = state.records.findIndex((r) => r.id === id);
      if (idx >= 0) {
        state.records.splice(idx, 1);
        state.deleted.push(id);
      }
      return ok({ id });
    }
    return fail(404, 'unknown route');
  };
  return { client: new CloudflareClient(cfg, fetchImpl), calls, cfg };
}

function fakeState(partial: Partial<FakeState> = {}): FakeState {
  return { records: [], created: 0, updated: [], deleted: [], nextId: 100, ...partial };
}

class FakeRepo {
  domains = new Map<string, TotalumDomainRecord>();
  operations = new Map<string, HostingDnsOperationRecord>();
  private seq = 0;

  seedDomain(row: Partial<TotalumDomainRecord> = {}): TotalumDomainRecord {
    const domain: TotalumDomainRecord = {
      id: 'dom-1',
      hostname: HOST,
      mavly_project_id: PROJECT,
      mavly_owner_id: 'owner-1',
      provider: 'totalum',
      domain_type: 'mavly_subdomain',
      verification_state: 'reserved',
      totalum_status: 'pending',
      totalum_ssl_status: 'pending',
      is_primary: true,
      dns_records: [{ type: 'CNAME', name: HOST, value: TARGET, purpose: 'routing' }],
      cloudflare_zone_id: null,
      cloudflare_record_id: null,
      dns_record_type: null,
      dns_record_content: null,
      dns_proxied: null,
      dns_ttl: null,
      dns_ownership_marker: null,
      cloudflare_status: null,
      certificate_state: null,
      https_state: null,
      last_verified_at: null,
      last_provider_error_code: null,
      created_at: '2026-01-01T00:00:00Z',
      updated_at: '2026-01-01T00:00:00Z',
      ...row,
    };
    this.domains.set(domain.id, domain);
    return domain;
  }

  async findDomain(hostname: string) {
    return [...this.domains.values()].find((d) => d.hostname === hostname) ?? null;
  }
  async listDomains() {
    return [...this.domains.values()];
  }
  async updateDomain(id: string, patch: Partial<TotalumDomainRecord>) {
    const row = this.domains.get(id);
    if (!row) return null;
    Object.assign(row, patch);
    return row;
  }
  async findDnsOperationByHostname(hostname: string) {
    return [...this.operations.values()].find((o) => o.hostname === hostname) ?? null;
  }
  async insertDnsOperation(
    row: Omit<HostingDnsOperationRecord, 'id' | 'created_at' | 'updated_at'>
  ) {
    if ([...this.operations.values()].some((o) => o.operation_id === row.operation_id)) {
      throw new TotalumHostingRepositoryError('duplicate', '23505', 409);
    }
    this.seq += 1;
    const op: HostingDnsOperationRecord = {
      ...row,
      id: `op-${this.seq}`,
      created_at: '2026-01-01T00:00:00Z',
      updated_at: '2026-01-01T00:00:00Z',
    };
    this.operations.set(op.id, op);
    return op;
  }
  async updateDnsOperation(id: string, patch: Partial<HostingDnsOperationRecord>) {
    const row = this.operations.get(id);
    if (!row) return null;
    Object.assign(row, patch);
    return row;
  }
}

function fakeTotalumDomainStatus(
  override?: Partial<TotalumDomainStatusPayload>
): () => Promise<{ ok: boolean; status: number; data: TotalumDomainStatusPayload | null }> {
  return async () => ({
    ok: true,
    status: 200,
    data: {
      hostname: HOST,
      status: 'active',
      sslStatus: 'active',
      dnsRecordsToAdd: [{ type: 'CNAME', name: HOST, value: TARGET }],
      verificationErrors: [],
      ...override,
    },
  });
}

function readinessDeps(partial: Partial<ReadinessDeps> = {}): ReadinessDeps {
  return {
    getTotalumDomainStatus: fakeTotalumDomainStatus(),
    async resolveCname() {
      return [TARGET];
    },
    async checkHttps() {
      return { ok: true, status: 200 };
    },
    ...partial,
  };
}

// ---------------------------------------------------------------------------
// Config
// ---------------------------------------------------------------------------

test('config is disabled by default and needs no token', () => {
  const cfg = resolveCloudflareConfig({});
  assert.equal(cfg.enabled, false);
  assert.equal(cfg.configured, false);
  assert.equal(cfg.customerSubdomainSuffix, 'sites.mavly.xyz');
  assert.equal(cfg.defaultProxied, false);
});

test('enabled automation without a token or zone id is a config error', () => {
  const cfg = resolveCloudflareConfig({ CLOUDFLARE_DNS_AUTOMATION_ENABLED: 'true' });
  assert.equal(cfg.configured, false);
  assert.ok(cfg.errors.some((e) => e.includes('CLOUDFLARE_API_TOKEN')));
  assert.ok(cfg.errors.some((e) => e.includes('CLOUDFLARE_ZONE_ID')));
});

test('enabled automation with token and zone id is configured', () => {
  const cfg = config();
  assert.equal(cfg.enabled, true);
  assert.equal(cfg.configured, true);
  assert.equal(cfg.errors.length, 0);
});

// ---------------------------------------------------------------------------
// Namespace safety
// ---------------------------------------------------------------------------

test('valid customer hostname passes', () => {
  const check = validateCustomerHostname(HOST, config());
  assert.equal(check.ok, true);
  assert.equal(check.label, 'mavtube');
});

test('root, www and outside-namespace hostnames are rejected', () => {
  const cfg = config();
  assert.equal(validateCustomerHostname('mavly.xyz', cfg).ok, false);
  assert.equal(validateCustomerHostname('www.mavly.xyz', cfg).ok, false);
  assert.equal(validateCustomerHostname('www.sites.mavly.xyz', cfg).ok, false);
  assert.equal(validateCustomerHostname('mavtube.example.com', cfg).ok, false);
  assert.equal(validateCustomerHostname('deep.mavtube.sites.mavly.xyz', cfg).ok, false);
  assert.equal(validateCustomerHostname('sites.mavly.xyz', cfg).ok, false);
});

// ---------------------------------------------------------------------------
// Totalum target selection
// ---------------------------------------------------------------------------

test('Totalum CNAME target is selected exactly and never guessed', () => {
  assert.equal(
    selectTotalumCnameTarget(
      [
        { type: 'TXT', name: `_verify.${HOST}`, value: 'token-123' },
        { type: 'CNAME', name: HOST, value: TARGET },
      ],
      HOST
    ),
    TARGET
  );
  assert.equal(
    selectTotalumCnameTarget([{ type: 'TXT', name: HOST, value: 'token-only' }], HOST),
    null
  );
  assert.equal(selectTotalumCnameTarget([], HOST), null);
  assert.equal(selectTotalumCnameTarget(null, HOST), null);
});

// ---------------------------------------------------------------------------
// Reconcile: create, reuse, update, conflicts
// ---------------------------------------------------------------------------

test('creates a DNS-only CNAME with proxied false', async () => {
  const state = fakeState();
  const { client, cfg, calls } = fakeClient(state);
  const result = await reconcileCnameRecord({
    client,
    config: cfg,
    input: { hostname: HOST, target: TARGET, projectId: PROJECT, storedRecordId: null },
  });
  assert.equal(result.ok, true);
  if (result.ok) {
    assert.equal(result.action, 'created');
    assert.equal(result.record.proxied, false);
    assert.equal(result.record.content, TARGET);
  }
  assert.equal(state.created, 1);
  const post = calls.find((c) => c.method === 'POST');
  assert.equal((post?.body as { proxied?: boolean })?.proxied, false);
});

test('matching managed record is reused, not duplicated', async () => {
  const state = fakeState({ records: [record({ id: 'rec-1' })] });
  const { client, cfg } = fakeClient(state);
  const result = await reconcileCnameRecord({
    client,
    config: cfg,
    input: { hostname: HOST, target: TARGET, projectId: PROJECT, storedRecordId: 'rec-1' },
  });
  assert.equal(result.ok, true);
  assert.equal(state.created, 0);
  assert.deepEqual(state.updated, []);
});

test('managed record with an old target is updated in place', async () => {
  const state = fakeState({ records: [record({ id: 'rec-1', content: 'old.example.com' })] });
  const { client, cfg } = fakeClient(state);
  const result = await reconcileCnameRecord({
    client,
    config: cfg,
    input: { hostname: HOST, target: TARGET, projectId: PROJECT, storedRecordId: 'rec-1' },
  });
  assert.equal(result.ok, true);
  assert.deepEqual(state.updated, ['rec-1']);
  assert.equal(state.records[0].content, TARGET);
});

test('unmanaged record is a conflict and is never overwritten', async () => {
  const state = fakeState({
    records: [record({ id: 'rec-9', comment: 'Someone else made this' })],
  });
  const { client, cfg } = fakeClient(state);
  const result = await reconcileCnameRecord({
    client,
    config: cfg,
    input: { hostname: HOST, target: TARGET, projectId: PROJECT, storedRecordId: null },
  });
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.code, 'DNS_CONFLICT_UNMANAGED');
  assert.equal(state.created, 0);
  assert.deepEqual(state.updated, []);
});

test('conflicting A record is reported and never deleted', async () => {
  const state = fakeState({ records: [record({ id: 'rec-a', type: 'A', content: '203.0.113.9' })] });
  const { client, cfg } = fakeClient(state);
  const result = await reconcileCnameRecord({
    client,
    config: cfg,
    input: { hostname: HOST, target: TARGET, projectId: PROJECT, storedRecordId: null },
  });
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.code, 'DNS_CONFLICT_TYPE');
  assert.deepEqual(state.deleted, []);
  assert.equal(state.records.length, 1);
});

test('MX and TXT records at the hostname are never touched during create', async () => {
  const state = fakeState({
    records: [
      record({ id: 'rec-mx', type: 'MX', content: 'mail.example.com' }),
      record({ id: 'rec-txt', type: 'TXT', content: 'v=spf1 -all' }),
    ],
  });
  const { client, cfg } = fakeClient(state);
  const result = await reconcileCnameRecord({
    client,
    config: cfg,
    input: { hostname: HOST, target: TARGET, projectId: PROJECT, storedRecordId: null },
  });
  assert.equal(result.ok, false);
  assert.deepEqual(state.deleted, []);
  assert.deepEqual(state.updated, []);
  assert.equal(state.records.length, 2);
});

test('outside-namespace hostname is rejected before any Cloudflare call', async () => {
  const state = fakeState();
  const { client, cfg, calls } = fakeClient(state);
  const result = await reconcileCnameRecord({
    client,
    config: cfg,
    input: { hostname: 'www.mavly.xyz', target: TARGET, projectId: PROJECT, storedRecordId: null },
  });
  assert.equal(result.ok, false);
  assert.equal(calls.length, 0);
});

// ---------------------------------------------------------------------------
// Managed record lookup for safe deletion
// ---------------------------------------------------------------------------

test('delete lookup requires the stored id and the ownership marker', async () => {
  const state = fakeState({ records: [record({ id: 'rec-1' })] });
  const { client } = fakeClient(state);
  assert.equal(
    (await findManagedRecord({ client, hostname: HOST, projectId: PROJECT, storedRecordId: 'rec-1' })).ok,
    true
  );
  assert.equal(
    (await findManagedRecord({ client, hostname: HOST, projectId: PROJECT, storedRecordId: 'rec-other' })).ok,
    false
  );
  assert.equal(
    (await findManagedRecord({ client, hostname: HOST, projectId: PROJECT, storedRecordId: null })).ok,
    false
  );

  const foreign = fakeState({ records: [record({ id: 'rec-2', comment: 'Not ours' })] });
  const second = fakeClient(foreign);
  assert.equal(
    (
      await findManagedRecord({
        client: second.client,
        hostname: HOST,
        projectId: PROJECT,
        storedRecordId: 'rec-2',
      })
    ).ok,
    false
  );
});

// ---------------------------------------------------------------------------
// Readiness verification
// ---------------------------------------------------------------------------

test('readiness is active only when DNS, Totalum domain, Totalum SSL and HTTPS pass', async () => {
  const state = fakeState({ records: [record({ id: 'rec-1' })] });
  const { client } = fakeClient(state);
  const result = await verifyDomainReadiness({
    hostname: HOST,
    target: TARGET,
    projectId: PROJECT,
    recordId: 'rec-1',
    client,
    deps: readinessDeps(),
    deadlineMs: 1_000,
    intervalMs: 10,
  });
  assert.equal(result.state, 'active');
  assert.equal(result.verified, true);
});

test('DNS propagation pending stays pending past the deadline', async () => {
  const state = fakeState({ records: [record({ id: 'rec-1' })] });
  const { client } = fakeClient(state);
  const result = await verifyDomainReadiness({
    hostname: HOST,
    target: TARGET,
    projectId: PROJECT,
    recordId: 'rec-1',
    client,
    deps: readinessDeps({
      async resolveCname() {
        return [];
      },
    }),
    deadlineMs: 60,
    intervalMs: 10,
  });
  assert.equal(result.verified, false);
  assert.equal(result.timedOut, true);
  assert.ok(result.attempts > 1);
});

test('HTTPS failure prevents active status', async () => {
  const state = fakeState({ records: [record({ id: 'rec-1' })] });
  const { client } = fakeClient(state);
  const result = await verifyDomainReadiness({
    hostname: HOST,
    target: TARGET,
    projectId: PROJECT,
    recordId: 'rec-1',
    client,
    deps: readinessDeps({
      async checkHttps() {
        return { ok: false, status: 502 };
      },
    }),
    deadlineMs: 60,
    intervalMs: 10,
  });
  assert.equal(result.verified, false);
  assert.notEqual(result.state, 'active');
});

test('Totalum pending SSL or verification error leaves the domain unverified', async () => {
  const state = fakeState({ records: [record({ id: 'rec-1' })] });
  const { client } = fakeClient(state);
  const result = await verifyDomainReadiness({
    hostname: HOST,
    target: TARGET,
    projectId: PROJECT,
    recordId: 'rec-1',
    client,
    deps: readinessDeps({
      getTotalumDomainStatus: fakeTotalumDomainStatus({
        status: 'pending',
        sslStatus: 'pending',
        verificationErrors: ['Waiting for CNAME propagation'],
      }),
    }),
    deadlineMs: 60,
    intervalMs: 10,
  });
  assert.equal(result.verified, false);
  assert.match(result.details.verificationChallenge ?? '', /CNAME/);
});

// ---------------------------------------------------------------------------
// Full automation flow
// ---------------------------------------------------------------------------

function automation(
  state: FakeState,
  repo: FakeRepo,
  domainStatusOverride?: Partial<TotalumDomainStatusPayload>
) {
  const { client, cfg } = fakeClient(state);
  return new CloudflareDnsAutomation({
    client,
    repo: repo as never,
    getTotalumDomainStatus: fakeTotalumDomainStatus(domainStatusOverride),
    config: cfg,
    readiness: readinessDeps(
      domainStatusOverride
        ? { getTotalumDomainStatus: fakeTotalumDomainStatus(domainStatusOverride) }
        : {}
    ),
  });
}

test('provision creates the record and marks the domain active', async () => {
  const state = fakeState();
  const repo = new FakeRepo();
  const domain = repo.seedDomain();
  const auto = automation(state, repo);
  const result = await auto.provisionDomain({
    userId: 'owner-1',
    mavlyProjectId: PROJECT,
    domain,
    maxWaitMs: 2_000,
  });
  assert.equal(result.status, 'active');
  assert.equal(result.verified, true);
  assert.equal(state.created, 1);
  assert.equal(domain.verification_state, 'active');
  assert.ok(domain.cloudflare_record_id);
  assert.equal(domain.dns_proxied, false);
});

test('provision is idempotent on retry: no second record', async () => {
  const state = fakeState();
  const repo = new FakeRepo();
  const domain = repo.seedDomain();
  const auto = automation(state, repo);
  await auto.provisionDomain({
    userId: 'owner-1',
    mavlyProjectId: PROJECT,
    domain,
    maxWaitMs: 2_000,
  });
  const again = await auto.provisionDomain({
    userId: 'owner-1',
    mavlyProjectId: PROJECT,
    domain,
    maxWaitMs: 2_000,
  });
  assert.equal(again.status, 'active');
  assert.equal(state.created, 1);
});

test('missing Totalum CNAME target fails without guessing a DNS value', async () => {
  const state = fakeState();
  const repo = new FakeRepo();
  const domain = repo.seedDomain({ dns_records: [] });
  const auto = automation(state, repo, { dnsRecordsToAdd: [] });
  const result = await auto.provisionDomain({
    userId: 'owner-1',
    mavlyProjectId: PROJECT,
    domain,
    dnsInstructions: [],
    maxWaitMs: 2_000,
  });
  assert.equal(result.code, 'TOTALUM_DNS_TARGET_MISSING');
  assert.equal(state.created, 0);
});

test('disabled automation never calls Cloudflare', async () => {
  const state = fakeState();
  const repo = new FakeRepo();
  const domain = repo.seedDomain();
  const disabledCfg = config({ CLOUDFLARE_DNS_AUTOMATION_ENABLED: 'false' });
  const { client, calls } = fakeClient(state, disabledCfg);
  const auto = new CloudflareDnsAutomation({
    client,
    repo: repo as never,
    getTotalumDomainStatus: fakeTotalumDomainStatus(),
    config: disabledCfg,
    readiness: readinessDeps(),
  });
  const result = await auto.provisionDomain({
    userId: 'owner-1',
    mavlyProjectId: PROJECT,
    domain,
  });
  assert.equal(result.code, 'DNS_AUTOMATION_DISABLED');
  assert.equal(calls.length, 0);
});

test('invalid Cloudflare token fails closed and creates nothing', async () => {
  const state = fakeState({ tokenStatus: 401 });
  const repo = new FakeRepo();
  const domain = repo.seedDomain();
  const auto = automation(state, repo);
  const result = await auto.provisionDomain({
    userId: 'owner-1',
    mavlyProjectId: PROJECT,
    domain,
    maxWaitMs: 2_000,
  });
  assert.equal(result.status, 'failed');
  assert.equal(state.created, 0);
});

test('removeDomain deletes only the verified Mavly record', async () => {
  const state = fakeState({ records: [record({ id: 'rec-1' })] });
  const repo = new FakeRepo();
  const domain = repo.seedDomain({ cloudflare_record_id: 'rec-1', verification_state: 'active' });
  const auto = automation(state, repo);
  const result = await auto.removeDomain({
    userId: 'owner-1',
    mavlyProjectId: PROJECT,
    domain,
  });
  assert.equal(result.ok, true);
  assert.deepEqual(state.deleted, ['rec-1']);
  assert.equal(state.records.length, 0);
});

test('removeDomain refuses an unmanaged record', async () => {
  const state = fakeState({ records: [record({ id: 'rec-9', comment: 'Not managed' })] });
  const repo = new FakeRepo();
  const domain = repo.seedDomain({ cloudflare_record_id: 'rec-9', verification_state: 'active' });
  const auto = automation(state, repo);
  const result = await auto.removeDomain({
    userId: 'owner-1',
    mavlyProjectId: PROJECT,
    domain,
  });
  assert.equal(result.ok, false);
  assert.deepEqual(state.deleted, []);
  assert.equal(state.records.length, 1);
});

test('custom domains are never provisioned by DNS automation', async () => {
  const state = fakeState();
  const repo = new FakeRepo();
  const domain = repo.seedDomain({ domain_type: 'custom', hostname: 'shop.example.com' });
  const auto = automation(state, repo);
  const result = await auto.provisionDomain({
    userId: 'owner-1',
    mavlyProjectId: PROJECT,
    domain,
  });
  assert.equal(result.status, 'failed');
  assert.equal(state.created, 0);
});
