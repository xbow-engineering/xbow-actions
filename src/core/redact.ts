/** Redacts secrets from exploit evidence before it goes into a GitHub issue, in every repository. */

const SECRET_HEADERS = [
  "authorization",
  "proxy-authorization",
  "cookie",
  "set-cookie",
  "x-api-key",
  "api-key",
  "x-auth-token",
  "x-csrf-token",
  "x-xsrf-token",
  "x-amz-security-token",
];

const HEADER_LINE = new RegExp(`^(\\s*(?:${SECRET_HEADERS.join("|")})\\s*:\\s*).+$`, "gim");
const BEARER = /\b(Bearer|Basic|Token)\s+[A-Za-z0-9._~+/=-]{8,}/g;
const JWT = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g;
const SECRET_PARAM =
  /\b((?:access_?token|refresh_?token|id_?token|api_?key|apikey|client_?secret|password|passwd|secret|session(?:id)?|sid)["']?\s*[=:]\s*["']?)[^"'&\s,}]+/gi;
const AWS_KEY = /\b(AKIA|ASIA)[0-9A-Z]{16}\b/g;
const PRIVATE_KEY = /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g;

export const REDACTED = "[REDACTED]";

export function redactSecrets(text: string, extra: Iterable<string> = []): string {
  let out = text
    .replace(PRIVATE_KEY, REDACTED)
    .replace(HEADER_LINE, `$1${REDACTED}`)
    .replace(BEARER, `$1 ${REDACTED}`)
    .replace(JWT, REDACTED)
    .replace(AWS_KEY, REDACTED)
    .replace(SECRET_PARAM, `$1${REDACTED}`);
  for (const secret of extra) {
    if (secret.length >= 4) out = out.split(secret).join(REDACTED);
  }
  return out;
}
