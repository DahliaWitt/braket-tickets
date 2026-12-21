import {CONVEX_CUSTOM_DOMAINS} from '../../shared/convex-custom-domains.ts';
import {getDeploymentKeyIdentity} from './deploy-key.ts';

/**
 * The URLs a deployment reports as `CONVEX_CLOUD_URL` and `CONVEX_SITE_URL`.
 * Convex calls them canonical URLs; the dashboard shows them under Override
 * Environment Variables.
 */
export type CanonicalUrls = {
  convexCloudUrl: string;
  convexSiteUrl: string;
};

export type CanonicalUrlPlan = {
  /** Deployment name, e.g. `bright-swordfish-194`. */
  deployment: string;
  /** Desired canonical URLs. The default hosts mean "no override". */
  target: CanonicalUrls;
  defaults: CanonicalUrls;
};

type RequestDestination = 'convexCloud' | 'convexSite';

type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

const DEFAULT_API_HOST = /^([a-z0-9-]+)\.convex\.cloud$/u;

export const PRODUCTION_DEPLOYMENT = deploymentOf(
  CONVEX_CUSTOM_DOMAINS.production.defaultApiHostname,
);

function deploymentOf(defaultApiHostname: string): string {
  const match = DEFAULT_API_HOST.exec(defaultApiHostname);
  if (!match) {
    throw new Error(`Not a default Convex API host: ${defaultApiHostname}`);
  }
  return match[1]!;
}

function defaultUrlsFor(deployment: string): CanonicalUrls {
  return {
    convexCloudUrl: `https://${deployment}.convex.cloud`,
    convexSiteUrl: `https://${deployment}.convex.site`,
  };
}

/**
 * Derive a deployment's canonical URLs from `CONVEX_URL`, the one setting in
 * Doppler. A custom `data.` host selects the deployment's custom pair from
 * `shared/convex-custom-domains.ts`. A default `.convex.cloud` host selects
 * the default pair, which clears any override.
 */
export function planCanonicalUrls(convexUrl: string): CanonicalUrlPlan {
  // Error messages never echo CONVEX_URL: a malformed value could carry
  // credentials, and CI logs keep whatever the sync prints.
  let url: URL;
  try {
    url = new URL(convexUrl);
  } catch {
    throw new Error('CONVEX_URL is not a valid URL.');
  }
  if (url.username || url.password) {
    throw new Error('CONVEX_URL must not contain credentials.');
  }
  const hostname = url.hostname.toLowerCase().replace(/\.$/u, '');
  if (
    url.protocol !== 'https:' ||
    url.port ||
    url.pathname !== '/' ||
    url.search ||
    url.hash
  ) {
    throw new Error(
      `CONVEX_URL must be a bare https:// origin to set canonical URLs (host ${hostname}).`,
    );
  }

  const custom = Object.values(CONVEX_CUSTOM_DOMAINS).find(
    (domain) => domain.apiHostname === hostname,
  );
  if (custom) {
    const deployment = deploymentOf(custom.defaultApiHostname);
    return {
      deployment,
      target: {
        convexCloudUrl: `https://${custom.apiHostname}`,
        convexSiteUrl: `https://${custom.httpActionsHostname}`,
      },
      defaults: defaultUrlsFor(deployment),
    };
  }

  const match = DEFAULT_API_HOST.exec(hostname);
  if (match) {
    const deployment = match[1]!;
    const defaults = defaultUrlsFor(deployment);
    return {deployment, target: defaults, defaults};
  }

  throw new Error(
    `CONVEX_URL host ${hostname} is neither <deployment>.convex.cloud nor a custom API host in shared/convex-custom-domains.ts`,
  );
}

/**
 * Check that the deploy key targets the deployment `CONVEX_URL` names, with
 * the key type the sync mode expects. Every `convex env set` in the sync goes
 * wherever the key points, so this must pass before the first write. Keys
 * that do not encode their deployment (project keys, legacy keys) are
 * refused: their target cannot be checked.
 */
export function assertDeployKeyTargets(
  deployKey: string | undefined,
  deployment: string,
  mode: 'dev' | 'prod',
): void {
  const identity = getDeploymentKeyIdentity(deployKey);
  if (!identity) {
    throw new Error(
      'CONVEX_DEPLOY_KEY must be a deployment key of the form <type>:<deployment>|<token>.',
    );
  }
  if (identity.deployment !== deployment) {
    throw new Error(
      `CONVEX_DEPLOY_KEY is for ${identity.deployment}, but CONVEX_URL points at ${deployment}.`,
    );
  }
  if (identity.type !== mode) {
    throw new Error(
      `CONVEX_DEPLOY_KEY is a ${identity.type} key, but this is a ${mode} sync.`,
    );
  }
}

export function describeCanonicalUrlPlan(plan: CanonicalUrlPlan): string[] {
  const describe = (value: string, fallback: string): string =>
    value === fallback ? `${value} (default)` : value;
  return [
    `CONVEX_CLOUD_URL = ${describe(plan.target.convexCloudUrl, plan.defaults.convexCloudUrl)}`,
    `CONVEX_SITE_URL = ${describe(plan.target.convexSiteUrl, plan.defaults.convexSiteUrl)}`,
  ];
}

function isCanonicalUrls(value: unknown): value is CanonicalUrls {
  return (
    typeof value === 'object' &&
    value !== null &&
    'convexCloudUrl' in value &&
    typeof value.convexCloudUrl === 'string' &&
    'convexSiteUrl' in value &&
    typeof value.convexSiteUrl === 'string'
  );
}

async function callDeploymentApi(
  fetchImpl: FetchLike,
  url: string,
  deployKey: string,
  body?: Record<string, string>,
): Promise<unknown> {
  const response = await fetchImpl(url, {
    method: body ? 'POST' : 'GET',
    headers: {
      Authorization: `Convex ${deployKey}`,
      'Content-Type': 'application/json',
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await response.text();
  if (!response.ok) {
    throw new Error(
      `${body ? 'POST' : 'GET'} ${url} failed with HTTP ${String(response.status)}: ${text}`,
    );
  }
  return text ? (JSON.parse(text) as unknown) : null;
}

/**
 * Point the deployment's canonical URLs at the plan's target through the
 * Convex deployment API (`get_canonical_urls`, `update_canonical_url`).
 * Returns one line per URL it changed; an up-to-date deployment returns none.
 */
export async function syncCanonicalUrls(
  plan: CanonicalUrlPlan,
  deployKey: string,
  fetchImpl: FetchLike = fetch,
): Promise<string[]> {
  const apiBase = `${plan.defaults.convexCloudUrl}/api/v1`;
  const current = await callDeploymentApi(
    fetchImpl,
    `${apiBase}/get_canonical_urls`,
    deployKey,
  );
  if (!isCanonicalUrls(current)) {
    throw new Error(
      `Unexpected get_canonical_urls response: ${JSON.stringify(current)}`,
    );
  }

  const updates: [RequestDestination, keyof CanonicalUrls][] = [
    ['convexCloud', 'convexCloudUrl'],
    ['convexSite', 'convexSiteUrl'],
  ];
  const changes: string[] = [];
  for (const [requestDestination, key] of updates) {
    const from = current[key].replace(/\/$/u, '');
    const to = plan.target[key];
    if (from === to) {
      continue;
    }
    // Omitting `url` resets the canonical URL to the default host.
    await callDeploymentApi(
      fetchImpl,
      `${apiBase}/update_canonical_url`,
      deployKey,
      to === plan.defaults[key]
        ? {requestDestination}
        : {requestDestination, url: to},
    );
    changes.push(`${key}: ${from} -> ${to}`);
  }
  return changes;
}
