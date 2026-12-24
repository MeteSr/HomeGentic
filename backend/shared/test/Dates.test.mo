// Unit tests for shared/Dates.mo yearOf: the UTC calendar year of a
// nanosecond timestamp. The canisters used to divide by a 365-day year,
// which runs ahead of the calendar by a day every four years, so from
// mid-December 2026 they thought it was already 2027.
// Run with scripts/ci/test-motoko-units.sh.
import Dates "../Dates";

let s : Int = 1_000_000_000; // nanoseconds per second
let day : Int = 86_400 * s;

assert Dates.yearOf(0) == 1970;
assert Dates.yearOf(day * 365 - 1) == 1970; // 1970-12-31 23:59:59.999…
assert Dates.yearOf(day * 365) == 1971;
// 2026-12-23T00:00:00Z (the 365-day division says 2027 here)
assert Dates.yearOf(1_797_984_000 * s) == 2026;
// 2026-12-31T23:59:59Z and 2027-01-01T00:00:00Z
assert Dates.yearOf(1_798_761_599 * s) == 2026;
assert Dates.yearOf(1_798_761_600 * s) == 2027;
// A leap day and the day after a leap year ends
assert Dates.yearOf(1_709_164_800 * s) == 2024; // 2024-02-29
assert Dates.yearOf(1_735_689_600 * s) == 2025; // 2025-01-01
// 2100 is not a leap year: 2100-12-31 and 2101-01-01
assert Dates.yearOf(4_133_894_400 * s) == 2100;
assert Dates.yearOf(4_133_980_800 * s) == 2101;
