# Connect a project and declare profiles

In NixFlash Desktop each system project owns its profiles. Open the repository that contains your system configuration, separate from the NixFlash application source. Two projects may reuse an ID. Only the active checkout and its reviewed revision supply the list. **Try sample data** opens a separate demonstration.

## Connect a repository

**Local folder** works with an existing checkout, including a private one. Choose a directory or paste its absolute path and select **Inspect project**. A subfolder resolves to its enclosing Git root. The inspection reads local files. It does not need a connection to GitHub. An existing clone keeps its path, project history and cache identity.

**From GitHub** creates a new local checkout. Choose this when you do not have one yet.

1. Paste the repository URL, for example `https://github.com/owner/repository` for public access or `git@github.com:owner/repository.git` for SSH. Never paste passwords or access tokens. For a private project use an authorized SSH key in an existing agent with a verified GitHub host key, or open a clone authenticated by your usual Git client.
2. Enter a branch such as `feature/rescue` or leave the field blank for the repository default. Use a branch name alone. Tags, commit URLs and paths within a repository are not accepted. The importer supports simple ASCII branch names containing letters, digits, dots, underscores, hyphens and slashes.
3. Choose an existing parent directory. Review the displayed destination, then select **Clone and inspect**. NixFlash contacts GitHub only on request. The importer fetches one branch into a private staging directory. It checks the committed files before checkout and publishes a new folder named after the repository. It refuses to overwrite an existing folder, including an empty one.
4. Review the displayed origin, branch, revision, lock and code in the clone. Expand **Source details** to read the profile IDs and their Nix targets before approving anything. The import grants no permission to evaluate Nix, build an image or erase a medium. Authorize the revision separately when ready.

The importer isolates Git configuration, disables hooks and redirects and never prompts for credentials. If your access depends on a custom SSH configuration, a credential helper or a different Git host, clone using your normal client and select **Local folder**. Import does not sign you in to a GitHub account or enumerate its repositories.

Use **Recent projects** to reopen a checkout. Reopening inspects it again. The recent list remembers the local root, name, revision and lock digest. It does not save a profile catalogue, approval or remote credential. Forgetting the entry leaves the directory and its data intact.

## Declare the images

Commit `flake.nix`, `flake.lock`, `nixflash.toml` and every module needed to build your images at the selected revision. Put the three named files in the repository root. Keep secrets and personal licences outside Git and the Nix store. Do not use symlinks or submodules in the snapshot.

The following example declares two independent outputs. Include only the ones your flake actually provides. Replace the sample IDs, labels, descriptions and output names with your own.

```toml
schema_version = 1

[[profiles]]
id = "field-console"
name = "Field console"
description = "ARM64 console with a serial terminal"
architecture = "aarch64"
kind = "sd_card"
encoding = "zstd"
target_attribute = "packages.aarch64-linux.console"

[[profiles]]
id = "rescue"
name = "Recovery workstation"
description = "Live system with the recovery tools"
architecture = "x86_64"
kind = "installer"
encoding = "raw"
target_attribute = "packages.x86_64-linux.recovery.live"
```

- Each `id` must be unique within the project and contain 1–64 ASCII letters, digits, underscores, hyphens or dots. The UI shows the project's own name, description and target.
- For an [ARM64 SD image](PI.md), use a raw `.img` or a Zstandard-compressed `.img.zst` and declare the corresponding encoding. Ordinary desktop previews need the image output alone.
- For optional system protection use a simple identifier beginning with a letter, digit or underscore and containing no dots. The image must actually use `nixosConfigurations.<id>.config.system.build.toplevel`. Select a package under `packages.aarch64-linux` or the matching `nixosConfigurations.<id>.config.system.build.sdImage`. See [Project caches](CACHES.md).
- For a [PC USB installer](USB.md), expose a single uncompressed hybrid ISO under a package such as `packages.x86_64-linux.recovery.live`. Choose any supported package path in that namespace. The media type and architecture still determine which checks and writer apply.
- Target attributes use literal dot-separated components of ASCII letters, digits, underscores or hyphens, with a total limit of 256 characters. NixFlash does not execute a discovery script or guess profiles from arbitrary flake outputs.

## Publish profile changes

Commit the edited declaration and its matching Nix outputs together. In Desktop, inspect the updated local checkout or use **Update Git project** to preview a fast-forward from the same branch on origin. Check what changed, then confirm. A changed project or revision clears selection and build consent. An uncommitted declaration or missing catalogue never falls back to another repository's profiles. Previous exports keep the metadata of the revision that produced them.

For a second branch in parallel, use a separate parent folder. To keep the existing cache and history for a project, continue using its original checkout.
