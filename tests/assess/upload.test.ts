import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { gunzipSync } from "node:zlib";

import { beforeAll, describe, expect, it } from "vite-plus/test";

import { normaliseSourcePath } from "../../src/assess/options.js";
import {
  gitArchive,
  gitHead,
  sourcePathspecs,
  uploadName,
  uploadNamePattern,
} from "../../src/assess/upload.js";

let repo: string;

beforeAll(() => {
  repo = mkdtempSync(path.join(tmpdir(), "xbow-upload-"));
  const files: Record<string, string> = {
    "README.md": "root",
    "services/api/src/app.ts": "api",
    "services/api/fixtures/big.json": "{}",
    "services/web/index.html": "web",
    "libs/shared/util.ts": "shared",
  };
  for (const [file, content] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
    writeFileSync(path.join(repo, file), content);
  }
  writeFileSync(path.join(repo, ".env"), "SECRET=1");
  writeFileSync(path.join(repo, ".gitignore"), ".env\n");
  const git = (...args: string[]) =>
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], {
      cwd: repo,
    });
  git("init", "-q");
  git("add", ".");
  git("commit", "-q", "-m", "init");
  writeFileSync(path.join(repo, "services/api/src/uncommitted.ts"), "not committed");
});

function tarEntries(data: Uint8Array): string[] {
  const tar = gunzipSync(data);
  const names: string[] = [];
  for (let offset = 0; offset + 512 <= tar.length;) {
    const header = tar.subarray(offset, offset + 512);
    const name = header.subarray(0, 100).toString("utf8").replace(/\0.*$/s, "");
    if (!name) break;
    const size = parseInt(
      header.subarray(124, 136).toString("utf8").replace(/\0.*$/s, "").trim() || "0",
      8,
    );
    const type = String.fromCharCode(header[156] ?? 0);
    if (type === "0" || type === "\0") names.push(name);
    offset += 512 + Math.ceil(size / 512) * 512;
  }
  return names.sort();
}

const archive = (sourcePath: string | undefined, exclude: string[] = []) =>
  gitArchive({
    cwd: repo,
    pathspecs: sourcePathspecs(sourcePath, exclude),
    maxBytes: 10_000_000,
  }).then(tarEntries);

describe("source upload archive", () => {
  it("contains the whole repository's committed files by default", async () => {
    expect(await archive(undefined)).toEqual([
      ".gitignore",
      "README.md",
      "libs/shared/util.ts",
      "services/api/fixtures/big.json",
      "services/api/src/app.ts",
      "services/web/index.html",
    ]);
  });

  it("contains only the source path, keeping repository paths, minus excludes", async () => {
    expect(await archive("services/api", ["services/api/fixtures/**"])).toEqual([
      "services/api/src/app.ts",
    ]);
  });

  it("fails clearly when the source path isn't committed", async () => {
    await expect(archive("services/missing")).rejects.toThrow(
      "Nothing to upload: `services/missing` doesn't match any files committed at HEAD.",
    );
  });
});

describe("normaliseSourcePath", () => {
  it.each([
    ["services/api", "services/api"],
    ["./services/api/", "services/api"],
    ["services\\api", "services/api"],
    [".", undefined],
    ["", undefined],
  ])("%j → %j", (input, expected) => {
    expect(normaliseSourcePath(input)).toBe(expected);
  });

  it.each(["/etc", "../other", "services/../../x", "C:/code"])("rejects %j", (input) => {
    expect(() => normaliseSourcePath(input)).toThrow(/must be a folder inside the repository/);
  });
});

describe("upload names", () => {
  it("uses ${reponame}-${shortsha}, with -docs for documentation", () => {
    const sha = "1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b";
    expect(uploadName("acme/my.app", sha, "source")).toBe("my.app-1a2b3c4");
    expect(uploadName("acme/my.app", sha, "documentation")).toBe("my.app-1a2b3c4-docs");
  });

  it("matches only this repository's uploads of one type", () => {
    const source = uploadNamePattern("acme/my.app", "source");
    expect(source.test("my.app-1a2b3c4")).toBe(true);
    expect(source.test("my.app-1a2b3c4-docs")).toBe(false);
    expect(source.test("myXapp-1a2b3c4")).toBe(false);
    expect(source.test("other-my.app-1a2b3c4")).toBe(false);
    expect(uploadNamePattern("acme/my.app", "documentation").test("my.app-1a2b3c4-docs")).toBe(
      true,
    );
  });

  it("reads the checked-out commit", async () => {
    const sha = execFileSync("git", ["rev-parse", "HEAD"], { cwd: repo, encoding: "utf8" }).trim();
    await expect(gitHead(repo)).resolves.toBe(sha);
    await expect(gitHead(tmpdir())).rejects.toThrow(/Uploads need an actions\/checkout/);
  });
});
