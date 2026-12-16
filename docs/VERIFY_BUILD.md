# Verifying that a deployed canister runs this source

Anyone can check that a HomeGentic canister on the Internet Computer runs the
code in this repository at a given release tag. The IC reports a module hash
for every canister: the sha256 of the wasm installed in it. Rebuild the tag,
hash the wasm, and compare.

## What the deploy already checks

- **Each deploy.** After installing, `scripts/deploy.sh` compares the module
  hash of every backend canister with the sha256 of the wasm it just built
  (the module `.icp/cache/artifacts/.refs/<name>` names, via
  `scripts/lib/module-hash.sh`) and fails on any difference.
- **Before tagging.** The testnet and mainnet workflows run
  `VERIFY=1 bash scripts/ops/release-manifest.sh` before they push the
  `testnet-*` or `mainnet-*` tag, so a tag never names a commit whose code
  isn't what's running.
- **Every mainnet release.** The GitHub release for each `mainnet-*` tag
  attaches `release-manifest.tsv`: each canister's ID, the module hash
  running, and the hash of the wasm built from the tag.
- **Every PR and push.** CI builds every canister twice, in two checkouts at
  different paths, and fails if any wasm differs
  (`scripts/ci/check-reproducible-build.sh`). So a rebuild of a tag gives the
  same bytes, as long as the toolchain matches.
- **Tags can't move.** The `Release tags` ruleset
  (`.github/rulesets/release-tags.json`) blocks updating or deleting
  `testnet-*` and `mainnet-*` tags. CI can still create them.

The frontend canister runs DFINITY's prebuilt certified-assets wasm (the
`@dfinity/static-site` recipe), not code built here, so it isn't part of
these checks. Its files are certified by the canister itself.

## Rebuild a release yourself

You need Linux x86-64, Node 22, `icp-cli` 1.11.0, `mops` and `ic-wasm` 1.0.0.
The compiler version is pinned in `mops.toml` (moc 1.16.1) and the packages in
`mops.lock`, so `mops install` fetches the same sources CI used. The `ic-wasm`
version matters: the build step writes metadata with it, so another version
can give different bytes.

icp-cli 1.9 and later keep each built module once, at
`.icp/cache/artifacts/.modules/<sha256>.wasm`, and write
`.icp/cache/artifacts/.refs/<name>` naming the module each canister built to.
Older icp-cli versions wrote `.icp/cache/artifacts/<name>` instead; a file left
there from an old build is ignored.

```bash
git clone https://github.com/MeteSr/homegentic && cd homegentic
git checkout mainnet-YYYYMMDD-HHMMSS        # the release tag
npm install -g @icp-sdk/icp-cli@1.11.0 ic-mops@3.8.2
# ic-wasm 1.0.0: https://github.com/dfinity/ic-wasm/releases/download/1.0.0/ic-wasm-x86_64-unknown-linux-musl.tar.xz
mops install
icp build quote                             # or any backend canister
sha256sum ".icp/cache/artifacts/.modules/$(cat .icp/cache/artifacts/.refs/quote).wasm"
```

Then compare it with the running module hash:

```bash
icp canister status <canister-id> -n ic     # "Module hash: 0x…"
```

The canister IDs are in `canister_ids.json` (the `ic` entries) and in the
release's `release-manifest.tsv`. The two hashes must match exactly. If they
don't, check that your toolchain versions match the ones above, then tell us
at support@homegentic.app.

## Applying the tag ruleset

Repository rulesets are a GitHub setting, not a file GitHub reads, so the
JSON in `.github/rulesets/` has to be applied once by a repository admin:

```bash
gh api -X POST repos/MeteSr/homegentic/rulesets --input .github/rulesets/release-tags.json
```

Or in GitHub: Settings → Rules → Rulesets → New ruleset → Import a ruleset,
and choose the file. Check it with
`gh api repos/MeteSr/homegentic/rulesets`: there should be a `tag` ruleset
named `Release tags` next to the branch ruleset.
