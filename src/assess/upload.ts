/**
 * Source and documentation uploads to XBOW. Archives come from `git archive HEAD`,
 * so only files committed at `HEAD` are sent.
 */

import { spawn } from "node:child_process";
import { createHash } from "node:crypto";

import { ActionError } from "../core/errors.js";
import type { Logger } from "../core/logger.js";
import { sleep, type XbowClient } from "../core/xbow/client.js";
import type { Assessment, Resource } from "../core/xbow/types.js";

/** Upload part size. Storage needs at least 5 MiB for every part except the last. */
export const PART_SIZE = 8 * 1024 * 1024;

export type ArchiveFn = (args: {
  cwd: string;
  pathspecs: string[];
  maxBytes: number;
}) => Promise<Uint8Array>;

/** Run `git archive --format=tar.gz HEAD`. Throws `ActionError` if git fails or the archive exceeds `maxBytes`. */
export const gitArchive: ArchiveFn = ({ cwd, pathspecs, maxBytes }) =>
  new Promise((resolve, reject) => {
    const child = spawn("git", ["archive", "--format=tar.gz", "HEAD", "--", ...pathspecs], { cwd });
    const chunks: Buffer[] = [];
    let size = 0;
    let stderr = "";
    let tooBig = false;
    child.stdout.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > maxBytes) {
        tooBig = true;
        child.kill();
        return;
      }
      chunks.push(chunk);
    });
    child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString()));
    child.on("error", (error) =>
      reject(new ActionError(`Could not run git archive: ${error.message}`)),
    );
    child.on("close", (code) => {
      if (tooBig) {
        reject(
          new ActionError(
            `The archive is larger than ${Math.round(maxBytes / 1024 / 1024)} MB (repository.maxSizeMb in the config file).`,
          ),
        );
      } else if (code !== 0) {
        const unmatched = /pathspec '(?::\([^)]*\))?([^']*)' did not match any files/.exec(stderr);
        reject(
          new ActionError(
            unmatched
              ? `Nothing to upload: \`${unmatched[1]}\` doesn't match any files committed at HEAD.`
              : `git archive failed${stderr ? `: ${stderr.trim()}` : ""}. Uploads need an actions/checkout of the repository.`,
          ),
        );
      } else {
        resolve(Buffer.concat(chunks));
      }
    });
  });

export type HeadFn = (cwd: string) => Promise<string>;

/** Full SHA of the commit checked out in `cwd` (`git rev-parse HEAD`). */
export const gitHead: HeadFn = (cwd) =>
  new Promise((resolve, reject) => {
    const child = spawn("git", ["rev-parse", "HEAD"], { cwd });
    let out = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => (out += chunk.toString()));
    child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString()));
    child.on("error", (error) => reject(new ActionError(`Could not run git: ${error.message}`)));
    child.on("close", (code) => {
      const sha = out.trim();
      if (code === 0 && /^[0-9a-f]{40,64}$/.test(sha)) resolve(sha);
      else
        reject(
          new ActionError(
            `Could not read the checked-out commit${stderr ? `: ${stderr.trim()}` : ""}. Uploads need an actions/checkout of the repository.`,
          ),
        );
    });
  });

/** Resource name for an upload: `<repo>-<shortsha>`, with `-docs` for documentation. */
export function uploadName(
  repository: string,
  sha: string,
  type: "source" | "documentation",
): string {
  const repo = repository.split("/").pop() || repository;
  const name = `${repo}-${sha.slice(0, 7)}`;
  return type === "source" ? name : `${name}-docs`;
}

/** Matches every upload name of `type` for this repository, whatever the commit. */
export function uploadNamePattern(repository: string, type: "source" | "documentation"): RegExp {
  const repo = (repository.split("/").pop() || repository).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`^${repo}-[0-9a-f]{7}${type === "source" ? "" : "-docs"}$`);
}

/** Pathspecs for the source archive: the repository or one folder, minus the excludes. */
export function sourcePathspecs(sourcePath: string | undefined, exclude: string[]): string[] {
  return [
    sourcePath ? `:(literal)${sourcePath}` : ".",
    ...exclude.map((glob) => `:(exclude,glob)${glob}`),
  ];
}

export function documentationPathspecs(globs: string[]): string[] {
  return globs.map((glob) => `:(glob)${glob}`);
}

export interface UploadDeps {
  client: XbowClient;
  logger: Logger;
  sleep?: (ms: number) => Promise<void>;
}

/** Upload one archive as a resource and wait until XBOW has processed it. */
export async function uploadResource(
  deps: UploadDeps,
  args: {
    organizationId: string;
    name: string;
    type: "source" | "documentation";
    data: Uint8Array;
    readyTimeoutMs?: number;
  },
): Promise<Resource> {
  const { client, logger } = deps;
  const fileName = `${args.type}.tar.gz`;
  const resource = await client.createResource(args.organizationId, {
    name: args.name,
    fileName,
    type: args.type,
  });

  const partCount = Math.max(1, Math.ceil(args.data.length / PART_SIZE));
  const partNumbers = Array.from({ length: partCount }, (_, i) => i + 1);
  const { parts } = await client.getUploadParts(resource.id, partNumbers);
  const uploaded: { partNumber: number; eTag: string }[] = [];
  for (const partNumber of partNumbers) {
    const part = parts.find((p) => p.partNumber === partNumber);
    if (!part) throw new ActionError(`XBOW did not return an upload URL for part ${partNumber}.`);
    const chunk = args.data.subarray((partNumber - 1) * PART_SIZE, partNumber * PART_SIZE);
    uploaded.push({ partNumber, eTag: await client.uploadPart(part.url, chunk) });
  }
  const sha256 = createHash("sha256").update(args.data).digest("hex");
  await client.commitResource(resource.id, { parts: uploaded, sha256 });
  logger.info(
    `Uploaded and committed ${args.type} ${args.name} (${formatBytes(args.data.length)}, ${partCount} ` +
      `part${partCount === 1 ? "" : "s"}) as resource ${resource.id}; waiting for XBOW to process it`,
  );

  return waitUntilReady(deps, resource.id, args.type, args.readyTimeoutMs, args.name);
}

async function waitUntilReady(
  deps: UploadDeps,
  resourceId: string,
  type: "source" | "documentation",
  readyTimeoutMs = 10 * 60_000,
  name?: string,
): Promise<Resource> {
  const wait = deps.sleep ?? sleep;
  const deadline = Date.now() + readyTimeoutMs;
  const label = `${type} upload ${name ?? resourceId}`;
  let last = "";
  for (;;) {
    const current = await deps.client.getResource(resourceId);
    if (current.status === "ready" || current.status === undefined) {
      deps.logger.info(`XBOW finished processing the ${label} (${resourceId}): ready`);
      return current;
    }
    if (current.status === "failed" || current.status === "deleted") {
      throw new ActionError(
        `XBOW could not process the ${label} (${current.status})${current.statusMessage ? `: ${current.statusMessage}` : ""}.`,
      );
    }
    const progress = `${current.status}${current.statusMessage ? `: ${current.statusMessage}` : ""}`;
    if (progress !== last) {
      deps.logger.info(`XBOW is processing the ${label}: ${progress}`);
      last = progress;
    }
    if (Date.now() > deadline) {
      throw new ActionError(
        `Timed out after ${Math.round(readyTimeoutMs / 60_000)} min waiting for XBOW to process the ${label} ` +
          `(last status: ${progress}). It may still finish; the next run reuses it once it's ready.`,
      );
    }
    await wait(5_000);
  }
}

/**
 * Reuse the upload named `name` if XBOW has it, waiting while it processes.
 * Otherwise build and upload it. Failed or deleted uploads are replaced.
 */
export async function ensureUpload(
  deps: UploadDeps,
  args: {
    organizationId: string;
    name: string;
    type: "source" | "documentation";
    existing: Resource[];
    build: () => Promise<Uint8Array>;
    readyTimeoutMs?: number;
  },
): Promise<{ resource: Resource; reused: boolean }> {
  const matches = args.existing
    .filter((r) => r.name === args.name && r.type === args.type)
    .filter((r) => r.status !== "failed" && r.status !== "deleted")
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const match = matches.find((r) => r.status === "ready" || r.status === undefined) ?? matches[0];
  if (match) {
    const resource =
      match.status === "ready" || match.status === undefined
        ? match
        : await waitUntilReady(deps, match.id, args.type, args.readyTimeoutMs, args.name);
    deps.logger.info(`Using the existing ${args.type} upload ${args.name} (${resource.id})`);
    return { resource, reused: true };
  }
  const data = await args.build();
  const resource = await uploadResource(deps, {
    organizationId: args.organizationId,
    name: args.name,
    type: args.type,
    data,
    ...(args.readyTimeoutMs === undefined ? {} : { readyTimeoutMs: args.readyTimeoutMs }),
  });
  return { resource, reused: false };
}

/**
 * Delete older uploads of `type` that match `pattern`. Keeps uploads this run or
 * an ongoing assessment uses, and the newest others up to `keep` in total.
 */
export async function rotateUploads(
  deps: UploadDeps,
  args: {
    organizationId: string;
    pattern: RegExp;
    type: "source" | "documentation";
    keep: number;
    current: string[];
    inFlight: Assessment[];
    existing?: Resource[];
  },
): Promise<string[]> {
  const protectedIds = new Set([
    ...args.current,
    ...args.inFlight.flatMap((a) => a.resourceIds ?? []),
  ]);
  const others = (args.existing ?? (await deps.client.listResources(args.organizationId)))
    .filter((r) => args.pattern.test(r.name) && r.type === args.type && r.status !== "deleted")
    .filter((r) => !args.current.includes(r.id))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const deleted: string[] = [];
  for (const resource of others.slice(Math.max(0, args.keep - args.current.length))) {
    if (protectedIds.has(resource.id)) continue;
    try {
      await deps.client.deleteResource(resource.id);
      deleted.push(resource.id);
    } catch (error) {
      deps.logger.warning(
        `Could not delete old upload ${resource.id}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
  if (deleted.length) deps.logger.info(`Deleted ${deleted.length} older ${args.type} upload(s)`);
  return deleted;
}

function formatBytes(n: number): string {
  return n < 1024 * 1024 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`;
}
