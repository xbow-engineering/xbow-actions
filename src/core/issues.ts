/**
 * Issue markers, the managed body section, labels and trusted authors for
 * `findings` and `verify-fix`. Asset labels are cut to GitHub's 50-character limit.
 */

export const MARKER_VERSION = "v1";

/** `<!-- xbow-finding:v1:<assetId>:<findingId> -->` */
export function findingMarker(assetId: string, findingId: string): string {
  return `<!-- xbow-finding:${MARKER_VERSION}:${assetId}:${findingId} -->`;
}

const MARKER_RE = /<!-- xbow-finding:(v\d+):([^:\s>]+):([^:\s>]+) -->/;

export interface ParsedMarker {
  version: string;
  assetId: string;
  findingId: string;
}

/** Parse the first finding marker in an issue body. */
export function parseMarker(body: string | null | undefined): ParsedMarker | undefined {
  const match = body ? MARKER_RE.exec(body) : null;
  if (!match || match[1] !== MARKER_VERSION) return undefined;
  return { version: match[1], assetId: match[2]!, findingId: match[3]! };
}

export const MANAGED_BEGIN = "<!-- xbow:begin -->";
export const MANAGED_END = "<!-- xbow:end -->";

/** A full issue body: marker, then the managed section. */
export function composeBody(marker: string, managed: string): string {
  return `${marker}\n${MANAGED_BEGIN}\n${managed.trim()}\n${MANAGED_END}\n`;
}

/** Replace the managed section and keep the rest. Returns undefined when its markers are gone. */
export function replaceManaged(body: string, managed: string): string | undefined {
  const start = body.indexOf(MANAGED_BEGIN);
  const end = body.indexOf(MANAGED_END, start + MANAGED_BEGIN.length);
  if (start === -1 || end === -1) return undefined;
  return `${body.slice(0, start)}${MANAGED_BEGIN}\n${managed.trim()}\n${body.slice(end)}`;
}

export const LABELS = {
  managed: "xbow",
  verifying: "xbow:verifying",
  wontFix: "xbow:wont-fix",
  closedManually: "xbow:closed-manually",
  agentFailed: "xbow:agent-failed",
  severity: (s: string) => `xbow:severity:${s}`,
  asset: (name: string) => `xbow:asset:${name}`.slice(0, 50),
} as const;

export const LABEL_COLOURS: Record<string, string> = {
  xbow: "5319e7",
  "xbow:verifying": "fbca04",
  "xbow:wont-fix": "cccccc",
  "xbow:closed-manually": "cccccc",
  "xbow:agent-failed": "d93f0b",
  "xbow:severity:critical": "b60205",
  "xbow:severity:high": "d93f0b",
  "xbow:severity:medium": "fbca04",
  "xbow:severity:low": "0e8a16",
  "xbow:severity:informational": "c5def5",
};

export function labelColour(name: string): string {
  return LABEL_COLOURS[name] ?? "ededed";
}

/** Default trusted issue authors: the token identity plus the Actions bot. */
export function trustedAuthors(identity: string, extra: string[] = []): Set<string> {
  return new Set([identity, "github-actions[bot]", ...extra].map((a) => a.toLowerCase()));
}

/** Hidden marker recording a re-test assessment on a verify-fix comment. */
export function verifyMarker(assessmentId: string): string {
  return `<!-- xbow-verify:${MARKER_VERSION}:${assessmentId} -->`;
}

export function parseVerifyMarker(body: string | null | undefined): string | undefined {
  const match = body ? /<!-- xbow-verify:v1:([^\s>]+) -->/.exec(body) : null;
  return match?.[1];
}
