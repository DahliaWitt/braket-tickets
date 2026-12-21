export type DeploymentKeyIdentity = {
  type: 'dev' | 'prod' | 'preview';
  deployment: string;
};

/**
 * Parse the current Convex deployment-scoped key format without retaining or
 * returning the secret token: `<type>:<deployment-name>|<token>`.
 *
 * Project keys select a deployment dynamically, and legacy or malformed keys
 * carry no trustworthy identity. All of those shapes return null; each caller
 * decides whether to reject them.
 */
export function getDeploymentKeyIdentity(
  deployKey: string | undefined,
): DeploymentKeyIdentity | null {
  if (!deployKey) {
    return null;
  }

  const match = /^(dev|prod|preview):([a-z0-9-]+)\|[^|\s]+$/u.exec(deployKey);
  if (!match) {
    return null;
  }

  return {
    type: match[1] as DeploymentKeyIdentity['type'],
    deployment: match[2]!,
  };
}
