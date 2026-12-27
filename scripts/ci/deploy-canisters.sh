#!/usr/bin/env bash
# Deploys and wires every backend canister on a local dfx replica.
#
# Extracted from .github/workflows/ci.yml's test-backend job (kept in sync
# with test-integration's identical block) so the exact same proven
# deploy+bootstrap+wiring sequence can be reused by other jobs (e.g.
# perf-regression.yml's live cycles benchmarks) without copy-pasting
# ~120 lines of YAML a second time. Assumes:
#   - dfx, mops and moc are already installed and DFX_MOC_PATH is exported
#   - `dfx start --clean --background` has already been run
#   - the working directory is the repo root
set -euo pipefail

DEPLOYER=$(dfx identity get-principal)

# perf-regression.yml runs this script from the PR head against the PR's *base*
# canisters, so wiring for a method a PR introduces must be skipped when the
# deployed canister predates it. Matches in bash, not `| grep -q`, which can
# SIGPIPE-fail under pipefail.
has_method() {
  local iface
  iface=$(dfx canister metadata "$1" candid:service 2>/dev/null || true)
  [[ "$iface" == *"$2"* ]]
}

# moc-wrapper (installed by ic-mops) delegates to mops moc 2.3.1.
# That moc still needs aaaaa-aa.did in the --actor-idl directory for
# canisters that import ic:aaaaa-aa.
mkdir -p .dfx/local/canisters/idl/
cp did/aaaaa-aa.did .dfx/local/canisters/idl/

# Deploy backend canisters explicitly — internet_identity and frontend are
# excluded because: (a) no backend canister imports II, (b) dfx deps pull
# fails on dfx 0.24.x with "dfx metadata not found" for the II canister.
dfx deploy auth --argument "(principal \"$DEPLOYER\")"
for canister in ai_proxy property job contractor quote payment photo \
  monitoring market report maintenance sensor listing agent fee bills recurring audit referrals; do
  dfx deploy "$canister"
done

# ── Bootstrap admin lists ────────────────────────────────────────────
# All canisters with an admin list use a bootstrap-nonce pattern (H-20 fix):
# setBootstrapNonce must be called first; addAdmin/initAdmins requires the
# nonce on first call, so a caller racing this deploy can't self-appoint
# as admin and lock out the real deployer.
BOOTSTRAP_NONCE=$(openssl rand -hex 16)
for canister in property job photo contractor quote report maintenance market sensor listing recurring bills monitoring referrals; do
  dfx canister call "$canister" setBootstrapNonce "(\"$BOOTSTRAP_NONCE\")"
  dfx canister call "$canister" addAdmin "(principal \"$DEPLOYER\", \"$BOOTSTRAP_NONCE\")"
done
for canister in payment agent fee; do
  dfx canister call "$canister" setBootstrapNonce "(\"$BOOTSTRAP_NONCE\")"
  dfx canister call "$canister" initAdmins "(vec { principal \"$DEPLOYER\" }, \"$BOOTSTRAP_NONCE\")" || true
done
dfx canister call payment grantSubscription "(principal \"$DEPLOYER\", variant { Pro })"

# ── Wire inter-canister IDs ──────────────────────────────────────────
AUTH_ID=$(dfx canister id auth)
PAYMENT_ID=$(dfx canister id payment)
PROPERTY_ID=$(dfx canister id property)
PHOTO_ID=$(dfx canister id photo)
QUOTE_ID=$(dfx canister id quote)
JOB_ID=$(dfx canister id job)
CONTRACTOR_ID=$(dfx canister id contractor)
SENSOR_ID=$(dfx canister id sensor)
REPORT_ID=$(dfx canister id report)
BILLS_ID=$(dfx canister id bills)
MAINTENANCE_ID=$(dfx canister id maintenance)
AUDIT_ID=$(dfx canister id audit)
REFERRALS_ID=$(dfx canister id referrals)
LISTING_ID=$(dfx canister id listing)
AGENT_ID=$(dfx canister id agent)
FEE_ID=$(dfx canister id fee)
MARKET_ID=$(dfx canister id market)

dfx canister call job         setPaymentCanisterId    "(\"$PAYMENT_ID\")"
dfx canister call property    setPaymentCanisterId    "(principal \"$PAYMENT_ID\")"
dfx canister call property    setQuoteCanisterId      "(principal \"$QUOTE_ID\")"
if has_method property setBillsCanisterId; then
  dfx canister call property  setBillsCanisterId      "(principal \"$BILLS_ID\")"
fi
if has_method property setReportCanisterId; then
  dfx canister call property  setReportCanisterId     "(principal \"$REPORT_ID\")"
fi
dfx canister call photo       setPaymentCanisterId    "(principal \"$PAYMENT_ID\")"
dfx canister call quote       setPaymentCanisterId    "(principal \"$PAYMENT_ID\")"
if has_method contractor setPaymentCanisterId; then
  dfx canister call contractor setPaymentCanisterId  "(principal \"$PAYMENT_ID\")"
fi
dfx canister call bills       setPaymentCanisterId    "(\"$PAYMENT_ID\")"
dfx canister call referrals   setPaymentCanisterId    "(\"$PAYMENT_ID\")"
dfx canister call job         setContractorCanisterId "(\"$CONTRACTOR_ID\")"
dfx canister call job         setPropertyCanisterId   "(\"$PROPERTY_ID\")"
dfx canister call photo       setPropertyCanisterId   "(principal \"$PROPERTY_ID\")"
# The base leg of the cycles benchmark deploys main's build, which predates this setter.
if has_method photo setJobCanisterId; then
  dfx canister call photo     setJobCanisterId        "(principal \"$JOB_ID\")"
fi
dfx canister call quote       setPropertyCanisterId   "(principal \"$PROPERTY_ID\")"
dfx canister call maintenance setPropertyCanisterId   "(principal \"$PROPERTY_ID\")"
dfx canister call quote       setContractorCanisterId "(principal \"$CONTRACTOR_ID\")"
dfx canister call contractor  setJobCanisterId        "(\"$JOB_ID\")"
if has_method contractor setQuoteCanisterId; then
  dfx canister call contractor setQuoteCanisterId    "(\"$QUOTE_ID\")"
fi
dfx canister call sensor      setJobCanisterId        "(\"$JOB_ID\")"
dfx canister call sensor      setPropertyCanisterId   "(\"$PROPERTY_ID\")"
dfx canister call report      setPropertyCanisterId   "(\"$PROPERTY_ID\")"
if has_method bills setPropertyCanisterId; then
  dfx canister call bills     setPropertyCanisterId   "(\"$PROPERTY_ID\")"
fi
dfx canister call report      setSensorCanisterId     "(\"$SENSOR_ID\")"
if has_method sensor addTrustedReader; then
  dfx canister call sensor    addTrustedReader        "(principal \"$REPORT_ID\")"
fi
dfx canister call report      setRiskJobCanisterId    "(\"$JOB_ID\")"
dfx canister call listing     setPropertyCanisterId   "(\"$PROPERTY_ID\")"
dfx canister call listing     setJobCanisterId        "(\"$JOB_ID\")"
dfx canister call listing     setReportCanisterId     "(\"$REPORT_ID\")"
dfx canister call listing     setMarketCanisterId     "(\"$MARKET_ID\")"
dfx canister call listing     setAgentCanisterId      "(\"$AGENT_ID\")"
dfx canister call listing     setFeeCanisterId        "(\"$FEE_ID\")"
if has_method listing setPhotoCanisterId; then
  dfx canister call listing   setPhotoCanisterId      "(\"$PHOTO_ID\")"
fi
dfx canister call agent       setListingCanisterId    "(\"$LISTING_ID\")"
dfx canister call fee         setListingCanisterId    "(\"$LISTING_ID\")"
dfx canister call market      setPropertyCanisterId   "(\"$PROPERTY_ID\")"
dfx canister call market      setJobCanisterId        "(\"$JOB_ID\")"
dfx canister call market      setListingCanisterId    "(\"$LISTING_ID\")"
# Introduced after the base branch: the perf benchmark's base leg deploys the
# base canisters with this script, so skip wiring they don't have yet.
if has_method market setReportCanisterId; then
  dfx canister call market    setReportCanisterId     "(\"$REPORT_ID\")"
fi
if has_method report setMarketCanisterId; then
  dfx canister call report    setMarketCanisterId     "(\"$MARKET_ID\")"
fi
if has_method property setJobCanisterId; then
  dfx canister call property  setJobCanisterId        "(principal \"$JOB_ID\")"
fi
if has_method property setListingCanisterId; then
  dfx canister call property  setListingCanisterId    "(principal \"$LISTING_ID\")"
fi
# Security audit 2026-11-10 (M-1, M-2); the base leg predates these setters.
if has_method property setPhotoCanisterId; then
  dfx canister call property  setPhotoCanisterId      "(principal \"$PHOTO_ID\")"
fi
if has_method job setPhotoCanisterId; then
  dfx canister call job       setPhotoCanisterId      "(\"$PHOTO_ID\")"
fi
dfx canister call recurring   setPropertyCanisterId   "(principal \"$PROPERTY_ID\")"
if has_method fee setQuoteCanisterId; then
  dfx canister call fee       setQuoteCanisterId      "(\"$QUOTE_ID\")"
  dfx canister call fee       setJobCanisterId        "(\"$JOB_ID\")"
fi
if has_method quote setFeeCanisterId; then
  dfx canister call quote     setFeeCanisterId        "(principal \"$FEE_ID\")"
fi
if has_method job setFeeCanisterId; then
  dfx canister call job       setFeeCanisterId        "(\"$FEE_ID\")"
fi

# ── Trusted canister lists ───────────────────────────────────────────
dfx canister call payment    addTrustedCanister "(principal \"$JOB_ID\")"
dfx canister call payment    addTrustedCanister "(principal \"$PROPERTY_ID\")"
dfx canister call payment    addTrustedCanister "(principal \"$PHOTO_ID\")"
dfx canister call payment    addTrustedCanister "(principal \"$QUOTE_ID\")"
dfx canister call contractor addTrustedCanister "(principal \"$JOB_ID\")"
dfx canister call property   addTrustedCanister "(principal \"$JOB_ID\")"
dfx canister call property   addTrustedCanister "(principal \"$PHOTO_ID\")"
dfx canister call property   addTrustedCanister "(principal \"$QUOTE_ID\")"
dfx canister call property   addTrustedCanister "(principal \"$REPORT_ID\")"
dfx canister call job        addTrustedCanister "(principal \"$SENSOR_ID\")"
dfx canister call job        addTrustedCanister "(principal \"$REPORT_ID\")"
dfx canister call job        addTrustedCanister "(principal \"$PHOTO_ID\")"
dfx canister call job        addTrustedCanister "(principal \"$CONTRACTOR_ID\")"
dfx canister call job        addTrustedCanister "(principal \"$PROPERTY_ID\")"
dfx canister call job        addTrustedCanister "(principal \"$MARKET_ID\")"

# ── Audit canister wiring ────────────────────────────────────────────
dfx canister call audit setBootstrapNonce "(\"$BOOTSTRAP_NONCE\")"
dfx canister call audit addAdmin "(principal \"$DEPLOYER\", \"$BOOTSTRAP_NONCE\")"
dfx canister call audit addTrustedCanister "(principal \"$AUTH_ID\")"
dfx canister call audit addTrustedCanister "(principal \"$PAYMENT_ID\")"
dfx canister call audit addTrustedCanister "(principal \"$PROPERTY_ID\")"
dfx canister call audit addTrustedCanister "(principal \"$REPORT_ID\")"
dfx canister call audit addTrustedCanister "(principal \"$PHOTO_ID\")"
dfx canister call audit setTrustedCanisterName "(principal \"$AUTH_ID\", \"auth\")"
dfx canister call audit setTrustedCanisterName "(principal \"$PAYMENT_ID\", \"payment\")"
dfx canister call audit setTrustedCanisterName "(principal \"$PROPERTY_ID\", \"property\")"
dfx canister call audit setTrustedCanisterName "(principal \"$REPORT_ID\", \"report\")"
dfx canister call audit setTrustedCanisterName "(principal \"$PHOTO_ID\", \"photo\")"
dfx canister call auth     setAuditCanisterId "(principal \"$AUDIT_ID\")"
dfx canister call payment  setAuditCanisterId "(principal \"$AUDIT_ID\")"
dfx canister call property setAuditCanisterId "(principal \"$AUDIT_ID\")"
dfx canister call report   setAuditCanisterId "(principal \"$AUDIT_ID\")"
dfx canister call photo    setAuditCanisterId "(principal \"$AUDIT_ID\")"
# Bid to List admin actions (fee) are audited; base builds of the perf
# benchmark predate the setter, so wire it only where it exists.
if has_method fee setAuditCanisterId; then
  dfx canister call audit addTrustedCanister "(principal \"$FEE_ID\")"
  dfx canister call audit setTrustedCanisterName "(principal \"$FEE_ID\", \"fee\")"
  dfx canister call fee      setAuditCanisterId "(principal \"$AUDIT_ID\")"
fi
# Bid to List admin actions (agent) are audited; base builds of the perf
# benchmark predate the setter, so wire it only where it exists.
if has_method agent setAuditCanisterId; then
  dfx canister call audit addTrustedCanister "(principal \"$AGENT_ID\")"
  dfx canister call audit setTrustedCanisterName "(principal \"$AGENT_ID\", \"agent\")"
  dfx canister call agent    setAuditCanisterId "(principal \"$AUDIT_ID\")"
fi
# Bid to List admin actions (listing) are audited; base builds of the perf
# benchmark predate the setter, so wire it only where it exists.
if has_method listing setAuditCanisterId; then
  dfx canister call audit addTrustedCanister "(principal \"$LISTING_ID\")"
  dfx canister call audit setTrustedCanisterName "(principal \"$LISTING_ID\", \"listing\")"
  dfx canister call listing  setAuditCanisterId "(principal \"$AUDIT_ID\")"
fi
