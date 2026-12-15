import assert from 'node:assert/strict';
import { resolveDodoConfig } from '../server/config.ts';

/**
 * Product-id environment contract.
 *
 * Deployments were configured with `DODO_PRODUCT_<PLAN>_<CYCLE>` while the
 * code read `DODO_<PLAN>[_YEARLY]_PRODUCT_ID`, so every plan resolved to an
 * empty id and checkout stayed disabled even though the provider had the
 * products. These tests pin both spellings and the precedence between them.
 *
 * No test asserts a real product id: every value here is a synthetic fixture.
 */

const CANONICAL = {
  starter: 'DODO_STARTER_PRODUCT_ID',
  pro: 'DODO_PRO_PRODUCT_ID',
  agency: 'DODO_AGENCY_PRODUCT_ID',
  starterYearly: 'DODO_STARTER_YEARLY_PRODUCT_ID',
  proYearly: 'DODO_PRO_YEARLY_PRODUCT_ID',
  agencyYearly: 'DODO_AGENCY_YEARLY_PRODUCT_ID',
} as const;

const LEGACY = {
  starter: 'DODO_PRODUCT_STARTER_MONTHLY',
  pro: 'DODO_PRODUCT_PRO_MONTHLY',
  agency: 'DODO_PRODUCT_AGENCY_MONTHLY',
  starterYearly: 'DODO_PRODUCT_STARTER_YEARLY',
  proYearly: 'DODO_PRODUCT_PRO_YEARLY',
  agencyYearly: 'DODO_PRODUCT_AGENCY_YEARLY',
} as const;

const KEYS = Object.keys(CANONICAL) as Array<keyof typeof CANONICAL>;

/** Runs `body` with only the given product-id variables set. */
function withEnv(
  vars: Partial<Record<keyof typeof CANONICAL, string>>,
  body: () => void
): void {
  const saved = new Map<string, string | undefined>();
  for (const key of KEYS) {
    for (const name of [CANONICAL[key], LEGACY[key]]) {
      saved.set(name, process.env[name]);
      delete process.env[name];
    }
  }

  for (const key of Object.keys(vars) as Array<keyof typeof CANONICAL>) {
    process.env[CANONICAL[key]] = vars[key];
  }

  try {
    body();
  } finally {
    for (const [name, value] of saved) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
}

let failures = 0;
function check(name: string, run: () => void): void {
  try {
    run();
    console.log(`PASS  ${name}`);
  } catch (err) {
    failures += 1;
    console.log(
      `FAIL  ${name} -> ${err instanceof Error ? err.message : String(err)}`
    );
  }
}

check('the Vercel-configured legacy names resolve every plan', () => {
  withEnv({}, () => {
    for (const key of KEYS) {
      process.env[LEGACY[key]] = `pdt_legacy_${key}`;
    }
    const config = resolveDodoConfig(false);
    const expected = (key: keyof typeof CANONICAL) =>
      key.endsWith('Yearly')
        ? config.yearlyProductIds[
            key.replace('Yearly', '') as 'starter' | 'pro' | 'agency'
          ]
        : config.productIds[key as 'starter' | 'pro' | 'agency'];

    for (const key of KEYS) {
      assert.equal(expected(key), `pdt_legacy_${key}`, key);
    }
  });
});

check('the canonical names resolve every plan', () => {
  withEnv(
    {
      starter: 'pdt_canon_starter',
      pro: 'pdt_canon_pro',
      agency: 'pdt_canon_agency',
      starterYearly: 'pdt_canon_starter_yearly',
      proYearly: 'pdt_canon_pro_yearly',
      agencyYearly: 'pdt_canon_agency_yearly',
    },
    () => {
      const config = resolveDodoConfig(false);
      assert.equal(config.productIds.starter, 'pdt_canon_starter');
      assert.equal(config.productIds.pro, 'pdt_canon_pro');
      assert.equal(config.productIds.agency, 'pdt_canon_agency');
      assert.equal(
        config.yearlyProductIds.starter,
        'pdt_canon_starter_yearly'
      );
      assert.equal(config.yearlyProductIds.pro, 'pdt_canon_pro_yearly');
      assert.equal(config.yearlyProductIds.agency, 'pdt_canon_agency_yearly');
    }
  );
});

check('the canonical name wins when both spellings are set', () => {
  withEnv({ starter: 'pdt_canon_starter' }, () => {
    process.env[LEGACY.starter] = 'pdt_legacy_starter';
    const config = resolveDodoConfig(false);
    assert.equal(config.productIds.starter, 'pdt_canon_starter');
  });
});

check('an unset plan stays empty rather than borrowing another plan id', () => {
  withEnv({ pro: 'pdt_canon_pro' }, () => {
    const config = resolveDodoConfig(false);
    assert.equal(config.productIds.starter, '');
    assert.equal(config.productIds.agency, '');
    assert.equal(config.productIds.pro, 'pdt_canon_pro');
  });
});

check('a malformed value is rejected without blocking a valid alias', () => {
  withEnv({}, () => {
    // No pdt_ prefix: rejected, and the legacy name is still consulted.
    process.env[CANONICAL.pro] = 'not-a-product-id';
    process.env[LEGACY.pro] = 'pdt_legacy_pro';
    const config = resolveDodoConfig(false);
    assert.equal(config.productIds.pro, 'pdt_legacy_pro');
  });
});

check('uppercase product ids are accepted', () => {
  withEnv({ agency: 'pdt_R8AWMPiV8RyJElcCKvAID' }, () => {
    const config = resolveDodoConfig(false);
    assert.equal(config.productIds.agency, 'pdt_R8AWMPiV8RyJElcCKvAID');
  });
});

check('a product id with a hyphen is rejected', () => {
  withEnv({ agency: 'pdt_R8AW-MPiV8RyJ' }, () => {
    const config = resolveDodoConfig(false);
    assert.equal(config.productIds.agency, '');
  });
});

if (failures > 0) {
  console.error(`\n${failures} product-id env test(s) failed`);
  process.exit(1);
}

console.log('\nALL PRODUCT-ID ENV TESTS PASS');