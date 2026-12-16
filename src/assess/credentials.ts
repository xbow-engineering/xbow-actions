/**
 * Plans credential changes for an asset. Changing sign-in values discards the
 * asset's checks, so by default only missing credentials and description changes
 * are applied. `rotateCredentials` pushes sign-in values and secrets, and
 * `pruneCredentials` deletes credentials the config doesn't list.
 */

import type { CredentialConfig } from "../core/config/schema.js";
import type { Credential, CredentialWrite } from "../core/xbow/types.js";

export type CredentialAction =
  | { kind: "create"; name: string; body: CredentialWrite }
  | { kind: "rotate"; name: string; id: string; body: CredentialWrite }
  | { kind: "describe"; name: string; id: string; body: CredentialWrite }
  | { kind: "delete"; name: string; id: string };

export interface CredentialPlan {
  actions: CredentialAction[];
  drift: string[];
}

/**
 * Plan credential changes. Description-only updates omit the password, so XBOW
 * keeps the secret and the checks.
 */
export function planCredentials(
  current: Credential[],
  desired: CredentialConfig[] | undefined,
  options: { rotate: boolean; prune: boolean },
): CredentialPlan {
  if (desired === undefined) return { actions: [], drift: [] };
  const actions: CredentialAction[] = [];
  const drift: string[] = [];
  const byName = new Map(current.map((c) => [c.name, c]));

  for (const want of desired) {
    const have = byName.get(want.name);
    const body = toWrite(want);
    if (!have) {
      actions.push({ kind: "create", name: want.name, body });
      continue;
    }
    const signInDiffers =
      have.type !== want.type ||
      (have.username ?? undefined) !== want.username ||
      (have.emailAddress ?? undefined) !== want.emailAddress;
    if (options.rotate) {
      actions.push({ kind: "rotate", name: want.name, id: have.id, body });
      continue;
    }
    if (signInDiffers) drift.push(`credential \`${want.name}\` sign-in details`);
    const wantDescription = want.description ?? "";
    if (have.description !== wantDescription) {
      const describeBody: CredentialWrite = {
        name: have.name,
        type: "username-password",
        description: wantDescription,
      };
      if (have.username) describeBody.username = have.username;
      if (have.emailAddress) describeBody.emailAddress = have.emailAddress;
      actions.push({ kind: "describe", name: want.name, id: have.id, body: describeBody });
    }
  }

  if (options.prune) {
    const wanted = new Set(desired.map((d) => d.name));
    for (const have of current) {
      if (!wanted.has(have.name)) actions.push({ kind: "delete", name: have.name, id: have.id });
    }
  }
  return { actions, drift };
}

/** Actions that discard the asset's checks. */
export function resetsChecks(action: CredentialAction): boolean {
  return action.kind !== "describe";
}

function toWrite(c: CredentialConfig): CredentialWrite {
  const body: CredentialWrite = {
    name: c.name,
    type: c.type,
    username: c.username,
    password: c.password,
    description: c.description ?? "",
  };
  if (c.emailAddress) body.emailAddress = c.emailAddress;
  if (c.authenticatorUri) body.authenticatorUri = c.authenticatorUri;
  return body;
}
