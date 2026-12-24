# lintoko rules

`mops check` and `mops lint` run these (`[lint] rules` in `mops.toml`; lintoko
is pinned in `[toolchain]`). They are taken unchanged from lintoko's
`example-rules` (github.com/caffeinelabs/lintoko, Apache-2.0), keeping only
the ones that agree with the ICP skills:

| Rule | Why |
| --- | --- |
| `assign-*` | `x += 1`, not `x := x + 1` |
| `no-bool-switch` | `if`, not `switch` on a `Bool` |
| `no-flexible`, `no-stable` | moc 2: no `flexible`/`stable` keywords |
| `no-pure-data-structures` | `mo:core` imperative `Map`/`Set`/`List` |
| `pun-fields` | `{ field }`, not `{ field = field }` |

Left out on purpose: `no-result` (the skills want `Result`, motoko-commandments
11), `no-let-else` (the skills use `let … else`), `case-types` and
`case-functions` (moc's generated type names in migration files and the
ICRC/HTTP method names must keep their spelling), `shared-caller`,
`only-return-primitives`, `transient-usage`, `unneeded-return`,
`nesting-limit` and the folder-layout rules.
