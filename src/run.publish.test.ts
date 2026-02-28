import { beforeEach, describe, expect, it, vi } from "vitest";
import { runPublish } from "./run.ts";

vi.mock("@actions/exec", () => ({
  getExecOutput: vi.fn(),
  exec: vi.fn(),
}));

vi.mock("@actions/core", () => ({
  warning: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
}));

vi.mock("@actions/github", () => ({
  context: {
    repo: {
      owner: "changesets",
      repo: "action",
    },
    ref: "refs/heads/some-branch",
    sha: "xeac7",
  },
  getOctokit: vi.fn(),
}));

vi.mock("./git.ts");
vi.mock("@changesets/ghcommit/git");

vi.mock("@manypkg/get-packages", () => ({
  getPackages: vi.fn(),
}));

vi.mock("node:fs/promises", () => ({
  default: {
    readFile: vi.fn(),
  },
}));

import { getExecOutput } from "@actions/exec";
import * as core from "@actions/core";
import { getPackages } from "@manypkg/get-packages";
import fs from "node:fs/promises";
import { Git } from "./git.ts";

const mockedGetExecOutput = vi.mocked(getExecOutput);
const mockedGetPackages = vi.mocked(getPackages);
const mockedReadFile = vi.mocked(fs.readFile);

const mockOctokit = {
  rest: {
    repos: {
      createRelease: vi.fn(),
    },
    git: {
      createRef: vi.fn(),
    },
  },
} as any;

const makePackage = (name: string, version: string, dir?: string) => ({
  packageJson: { name, version },
  dir: dir ?? `/packages/${name}`,
});

function fakeChangelog(version: string) {
  return `# pkg

## ${version}

### Minor Changes

- Some change
`;
}

beforeEach(() => {
  vi.clearAllMocks();
  mockedReadFile.mockImplementation(async () => {
    throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
  });
});

describe("publish", () => {
  it("returns published packages when all succeed (exit code 0)", async () => {
    mockedGetExecOutput.mockResolvedValue({
      exitCode: 0,
      stdout:
        "New tag:  @scope/pkg-a@1.0.0\nNew tag:  @scope/pkg-b@2.0.0\n",
      stderr: "",
    });

    mockedGetPackages.mockResolvedValue({
      tool: "pnpm" as const,
      packages: [
        makePackage("@scope/pkg-a", "1.0.0"),
        makePackage("@scope/pkg-b", "2.0.0"),
      ],
      root: makePackage("root", "0.0.0", "/") as any,
    });

    const git = new Git({ cwd: "/test" });

    const result = await runPublish({
      script: "changeset publish",
      githubToken: "fake-token",
      git,
      octokit: mockOctokit,
      createGithubReleases: false,
      cwd: "/test",
    });

    expect(result).toEqual({
      published: true,
      publishedPackages: [
        { name: "@scope/pkg-a", version: "1.0.0" },
        { name: "@scope/pkg-b", version: "2.0.0" },
      ],
    });
    expect(result).not.toHaveProperty("publishFailed");
  });

  it("creates tags and releases for successfully published packages even when publish exits non-zero", async () => {
    mockedGetExecOutput.mockResolvedValue({
      exitCode: 1,
      stdout: "New tag:  @scope/pkg-a@1.0.0\n",
      stderr: "ERR: @scope/pkg-b publish failed",
    });

    mockedGetPackages.mockResolvedValue({
      tool: "pnpm" as const,
      packages: [
        makePackage("@scope/pkg-a", "1.0.0"),
        makePackage("@scope/pkg-b", "2.0.0"),
      ],
      root: makePackage("root", "0.0.0", "/") as any,
    });

    mockedReadFile.mockResolvedValue(fakeChangelog("1.0.0"));

    const git = new Git({ cwd: "/test" });

    const result = await runPublish({
      script: "changeset publish",
      githubToken: "fake-token",
      git,
      octokit: mockOctokit,
      createGithubReleases: true,
      cwd: "/test",
    });

    expect(result).toEqual({
      published: true,
      publishedPackages: [{ name: "@scope/pkg-a", version: "1.0.0" }],
      publishFailed: true,
      exitCode: 1,
    });

    // Tag was pushed for the successful package
    expect(git.pushTag).toHaveBeenCalledWith("@scope/pkg-a@1.0.0");
    expect(git.pushTag).toHaveBeenCalledTimes(1);

    // Release was created for the successful package
    expect(mockOctokit.rest.repos.createRelease).toHaveBeenCalledTimes(1);

    // Warning and error were logged
    expect(core.warning).toHaveBeenCalledWith(
      expect.stringContaining("@scope/pkg-a@1.0.0")
    );
    expect(core.error).toHaveBeenCalledWith(
      expect.stringContaining("@scope/pkg-b publish failed")
    );
  });

  it("throws when publish fails completely with no packages published", async () => {
    mockedGetExecOutput.mockResolvedValue({
      exitCode: 1,
      stdout: "",
      stderr: "authentication error",
    });

    mockedGetPackages.mockResolvedValue({
      tool: "pnpm" as const,
      packages: [makePackage("@scope/pkg-a", "1.0.0")],
      root: makePackage("root", "0.0.0", "/") as any,
    });

    const git = new Git({ cwd: "/test" });

    await expect(
      runPublish({
        script: "changeset publish",
        githubToken: "fake-token",
        git,
        octokit: mockOctokit,
        createGithubReleases: true,
        cwd: "/test",
      })
    ).rejects.toThrow("No packages were published successfully");

    // No tags or releases should be created
    expect(git.pushTag).not.toHaveBeenCalled();
    expect(mockOctokit.rest.repos.createRelease).not.toHaveBeenCalled();
  });

  it("returns published: false when exit code is 0 but no packages detected", async () => {
    mockedGetExecOutput.mockResolvedValue({
      exitCode: 0,
      stdout: "No unpublished packages\n",
      stderr: "",
    });

    mockedGetPackages.mockResolvedValue({
      tool: "pnpm" as const,
      packages: [makePackage("@scope/pkg-a", "1.0.0")],
      root: makePackage("root", "0.0.0", "/") as any,
    });

    const git = new Git({ cwd: "/test" });

    const result = await runPublish({
      script: "changeset publish",
      githubToken: "fake-token",
      git,
      octokit: mockOctokit,
      createGithubReleases: true,
      cwd: "/test",
    });

    expect(result).toEqual({ published: false });
  });

  it("returns partial failure result without pushing tags when createGithubReleases is false", async () => {
    mockedGetExecOutput.mockResolvedValue({
      exitCode: 1,
      stdout: "New tag:  @scope/pkg-a@1.0.0\n",
      stderr: "ERR: @scope/pkg-b publish failed",
    });

    mockedGetPackages.mockResolvedValue({
      tool: "pnpm" as const,
      packages: [
        makePackage("@scope/pkg-a", "1.0.0"),
        makePackage("@scope/pkg-b", "2.0.0"),
      ],
      root: makePackage("root", "0.0.0", "/") as any,
    });

    const git = new Git({ cwd: "/test" });

    const result = await runPublish({
      script: "changeset publish",
      githubToken: "fake-token",
      git,
      octokit: mockOctokit,
      createGithubReleases: false,
      cwd: "/test",
    });

    expect(result).toEqual({
      published: true,
      publishedPackages: [{ name: "@scope/pkg-a", version: "1.0.0" }],
      publishFailed: true,
      exitCode: 1,
    });

    // Tags should NOT be pushed when createGithubReleases is false
    expect(git.pushTag).not.toHaveBeenCalled();
    expect(mockOctokit.rest.repos.createRelease).not.toHaveBeenCalled();
  });

  it("handles root package publish successfully", async () => {
    mockedGetExecOutput.mockResolvedValue({
      exitCode: 0,
      stdout: "New tag: v1.0.0\n",
      stderr: "",
    });

    mockedGetPackages.mockResolvedValue({
      tool: "root" as const,
      packages: [makePackage("my-package", "1.0.0")],
      root: makePackage("root", "0.0.0", "/") as any,
    });

    const git = new Git({ cwd: "/test" });

    const result = await runPublish({
      script: "changeset publish",
      githubToken: "fake-token",
      git,
      octokit: mockOctokit,
      createGithubReleases: false,
      cwd: "/test",
    });

    expect(result).toEqual({
      published: true,
      publishedPackages: [{ name: "my-package", version: "1.0.0" }],
    });
  });
});
