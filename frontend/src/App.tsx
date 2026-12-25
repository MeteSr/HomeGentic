import React, { Suspense, useEffect } from "react";
import { Routes, Route, Navigate, useLocation } from "react-router-dom";
import { Toaster } from "react-hot-toast";
import { AuthProvider } from "@/contexts/AuthContext";
import { useAuthStore } from "@/store/authStore";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import { errorTracker } from "@/services/errorTracker";
import { RouteAnnouncer } from "@/components/RouteAnnouncer";
import { AppMain, SkipLink } from "@/components/MainLandmark";

/** Records route changes as navigation breadcrumbs in the error tracker. */
function NavigationTracker() {
  const location = useLocation();
  useEffect(() => {
    errorTracker.trackNavigation(location.pathname);
  }, [location.pathname]);
  return null;
}

// Critical path — kept static: the pages a first-time or returning visitor
// lands on directly. Everything else loads on demand.
import LandingPage           from "@/pages/LandingPage";
import LoginPage             from "@/pages/LoginPage";
import PricingPage           from "@/pages/PricingPage";

// All other pages lazy-loaded (split into separate chunks)
const publicPages = () => import("@/pages/publicPages");
const PrivacyPolicyPage          = React.lazy(() => publicPages().then((m) => ({ default: m.PrivacyPolicyPage })));
const TermsOfServicePage         = React.lazy(() => publicPages().then((m) => ({ default: m.TermsOfServicePage })));
const SupportPage                = React.lazy(() => publicPages().then((m) => ({ default: m.SupportPage })));
const FAQPage                    = React.lazy(() => publicPages().then((m) => ({ default: m.FAQPage })));
const GiftPage                   = React.lazy(() => publicPages().then((m) => ({ default: m.GiftPage })));
const RedeemGiftPage             = React.lazy(() => publicPages().then((m) => ({ default: m.RedeemGiftPage })));
const TrialInvitePage            = React.lazy(() => publicPages().then((m) => ({ default: m.TrialInvitePage })));
const ContractorVerifyPage       = React.lazy(() => publicPages().then((m) => ({ default: m.ContractorVerifyPage })));
const ForProsPage                = React.lazy(() => publicPages().then((m) => ({ default: m.ForProsPage })));
const PaymentSuccessPage         = React.lazy(() => publicPages().then((m) => ({ default: m.PaymentSuccessPage })));
const PaymentFailurePage         = React.lazy(() => publicPages().then((m) => ({ default: m.PaymentFailurePage })));
const SampleReportPage           = React.lazy(() => publicPages().then((m) => ({ default: m.SampleReportPage })));
const RegisterPage               = React.lazy(() => import("@/pages/RegisterPage"));
const MobileAuthPage             = React.lazy(() => import("@/pages/MobileAuthPage"));
const MobileAuthReturnPage       = React.lazy(() => import("@/pages/MobileAuthReturnPage"));
const McpConnectPage             = React.lazy(() => import("@/pages/McpConnectPage"));
const JobberImportPage           = React.lazy(() => import("@/pages/JobberImportPage"));
const DashboardPage              = React.lazy(() => import("@/pages/DashboardPage"));
const PropertyDetailPage         = React.lazy(() => import("@/pages/PropertyDetailPage"));
const VerifyLayout              = React.lazy(() => import("@/pages/PropertyVerify/VerifyLayout"));
const VerifyClaimPage           = React.lazy(() => import("@/pages/PropertyVerify/VerifyClaimPage"));
const VerifyIdentityPage        = React.lazy(() => import("@/pages/PropertyVerify/VerifyIdentityPage"));
const VerifyDocumentPage        = React.lazy(() => import("@/pages/PropertyVerify/VerifyDocumentPage"));
const VerifyRepresentativePage  = React.lazy(() => import("@/pages/PropertyVerify/VerifyRepresentativePage"));
const VerifyStatusPage          = React.lazy(() => import("@/pages/PropertyVerify/VerifyStatusPage"));
const VerifyExpiredPage         = React.lazy(() => import("@/pages/PropertyVerify/VerifyExpiredPage"));
const VerifyContestedPage       = React.lazy(() => import("@/pages/PropertyVerify/VerifyContestedPage"));
const SystemAgesPage             = React.lazy(() => import("@/pages/SystemAgesPage"));
const ImprovementsRecordPage     = React.lazy(() => import("@/pages/ImprovementsRecordPage"));
const JobCloseoutPage           = React.lazy(() => import("@/pages/JobCloseoutPage"));
const MoveInPlanPage             = React.lazy(() => import("@/pages/MoveInPlanPage"));
const SuccessorPage              = React.lazy(() => import("@/pages/SuccessorPage"));
const SuccessorClaimPage         = React.lazy(() => import("@/pages/SuccessorClaimPage"));
const SuccessorClaimsPage        = React.lazy(() => import("@/pages/SuccessorClaimsPage"));
const JobCreatePage              = React.lazy(() => import("@/pages/JobCreatePage"));
const JobsPage                   = React.lazy(() => import("@/pages/JobsPage"));
const QuoteRequestPage           = React.lazy(() => import("@/pages/QuoteRequestPage"));
const QuoteDetailPage            = React.lazy(() => import("@/pages/QuoteDetailPage"));
const SettingsPage               = React.lazy(() => import("@/pages/SettingsPage"));
const ContractorDashboardPage    = React.lazy(() => import("@/pages/ContractorDashboardPage"));
const ContractorProfilePage      = React.lazy(() => import("@/pages/ContractorProfilePage"));
const ContractorPublicPage       = React.lazy(() => import("@/pages/ContractorPublicPage"));
const ContractorBrowsePage       = React.lazy(() => import("@/pages/ContractorBrowsePage"));
const MarketIntelligencePage     = React.lazy(() => import("@/pages/MarketIntelligencePage"));
const ReportPage                 = React.lazy(() => import("@/pages/ReportPage"));
const BadgePage                  = React.lazy(() => import("@/pages/BadgePage"));
const ScoreCertPage              = React.lazy(() => import("@/pages/ScoreCertPage"));
const VerifyRecordPage           = React.lazy(() => import("@/pages/VerifyRecordPage"));
const VerifyAgentPage            = React.lazy(() => import("@/pages/VerifyAgentPage"));
const AssistantHelpPage          = React.lazy(() => import("@/pages/AssistantHelpPage"));
const SharedHouseGuidePage       = React.lazy(() => import("@/pages/SharedHouseGuidePage"));
const EmergencyCardPage          = React.lazy(() => import("@/pages/EmergencyCardPage"));
const ProblemHelpPage            = React.lazy(() => import("@/pages/ProblemHelpPage"));
const PredictiveMaintenancePage  = React.lazy(() => import("@/pages/PredictiveMaintenancePage"));
const AdminDashboardPage         = React.lazy(() => import("@/pages/AdminDashboardPage"));
const SensorPage                 = React.lazy(() => import("@/pages/SensorPage"));
const WarrantyWalletPage         = React.lazy(() => import("@/pages/WarrantyWalletPage"));
const InsuranceDefensePage       = React.lazy(() => import("@/pages/InsuranceDefensePage"));
const ResaleReadyPage            = React.lazy(() => import("@/pages/ResaleReadyPage"));
const RecurringServiceCreatePage = React.lazy(() => import("@/pages/RecurringServiceCreatePage"));
const RecurringServiceDetailPage = React.lazy(() => import("@/pages/RecurringServiceDetailPage"));
const PeoplePage                 = React.lazy(() => import("@/pages/PeoplePage"));
// NeighborhoodHealthPage intentionally not routed — page kept for future re-enable
// const NeighborhoodHealthPage  = React.lazy(() => import("@/pages/NeighborhoodHealthPage"));
const ListingNewPage             = React.lazy(() => import("@/pages/ListingNewPage"));
const ListingDetailPage          = React.lazy(() => import("@/pages/ListingDetailPage"));
const FsboListingPage            = React.lazy(() => import("@/pages/FsboListingPage"));
const FsboSearchPage             = React.lazy(() => import("@/pages/FsboSearchPage"));
const FsboListingManagerPage     = React.lazy(() => import("@/pages/FsboListingManagerPage"));
const HomeSystemsEstimatorPage   = React.lazy(() => import("@/pages/HomeSystemsEstimatorPage"));
const CheckAddressPage           = React.lazy(() => import("@/pages/CheckAddressPage"));
const SellPage                   = React.lazy(() => import("@/pages/SellPage"));
const PriceLookupPage            = React.lazy(() => import("@/pages/PriceLookupPage"));
const InstantForecastPage        = React.lazy(() => import("@/pages/InstantForecastPage"));
const CheckoutPage               = React.lazy(() => import("@/pages/CheckoutPage"));
const MobilePlansPage            = React.lazy(() => import("@/pages/MobilePlansPage"));
const PropertyTransferClaimPage  = React.lazy(() => import("@/pages/PropertyTransferClaimPage"));
const PropertyManagerClaimPage   = React.lazy(() => import("@/pages/PropertyManagerClaimPage"));
const DemoPage                   = React.lazy(() => import("@/pages/DemoPage"));
const BuyersTruthKitPage         = React.lazy(() => import("@/pages/BuyersTruthKitPage"));
const AgentVerifyPage            = React.lazy(() => import("@/pages/AgentVerifyPage"));
const AgentListingsPage          = React.lazy(() => import("@/pages/AgentListingsPage"));
const AgentBidFormPage           = React.lazy(() => import("@/pages/AgentBidFormPage"));
const AgentBidsPage              = React.lazy(() => import("@/pages/AgentBidsPage"));
const AgentAwardPage             = React.lazy(() => import("@/pages/AgentAwardPage"));
const BrokeragePage              = React.lazy(() => import("@/pages/BrokeragePage"));
const NotFoundPage               = React.lazy(() => import("@/pages/NotFoundPage"));

const PageLoader = () => (
  <div style={{ minHeight: "100vh", display: "flex", alignItems: "center", justifyContent: "center", backgroundColor: "#F4F1EB" }}>
    <div className="spinner-lg" role="status" aria-label="Loading" />
  </div>
);

/**
 * Resets the per-route ErrorBoundary whenever the URL changes so a user
 * navigating away from a broken page gets a fresh render on the next route.
 */
function RouteErrorBoundary({ children }: { children: React.ReactNode }) {
  const location = useLocation();
  return (
    <ErrorBoundary key={location.pathname}>
      {children}
    </ErrorBoundary>
  );
}

function ProtectedRoute({ children }: { children: React.ReactNode }) {
  const { isAuthenticated, isLoading } = useAuthStore();

  if (isLoading) return <PageLoader />;
  if (!isAuthenticated) return <Navigate to="/login" replace />;
  return <>{children}</>;
}

// Blocks Free-tier homeowners from the two remaining Pro-only pages:
// Insurance Defense and Resale Ready. Every other homeowner page (Market
// Intelligence, Predictive Maintenance, Sensors, Warranty Wallet,
// Recurring Services, People, and the core property/job/quote/photo flow)
// is open to Free via plain ProtectedRoute — this guard's name is now
// broader than what it actually gates.
// ContractorFree passes through — only plain "Free" on a Homeowner role is rejected. tier===null means still loading; hold here
// to avoid a flash redirect before the subscription fetch resolves.
function PaidHomeownerRoute({ children }: { children: React.ReactNode }) {
  const { isAuthenticated, isLoading, tier, profile } = useAuthStore();

  if (isLoading) return <PageLoader />;
  if (!isAuthenticated) return <Navigate to="/login" replace />;
  if (tier === null) return <PageLoader />;
  if (tier === "Free" && profile?.role === "Homeowner") {
    return <Navigate to="/pricing" replace />;
  }
  return <>{children}</>;
}

// Bid to List agent side — requires the Realtor role. A1 (verify) is reachable
// once authenticated as a Realtor; the individual A2-A5 pages check
// isVerifiedAgent() themselves and redirect to /agents/verify when it's false,
// since verification status is fetched async and shouldn't block routing here.
function RealtorRoute({ children }: { children: React.ReactNode }) {
  const { isAuthenticated, isLoading, profile } = useAuthStore();

  if (isLoading) return <PageLoader />;
  if (!isAuthenticated) return <Navigate to="/login" replace />;
  if (profile?.role !== "Realtor") return <Navigate to="/dashboard" replace />;
  return <>{children}</>;
}

export default function App() {
  return (
    <ErrorBoundary global>
      <AuthProvider>
        <Toaster
          position="top-right"
          toastOptions={{
            style: { borderRadius: 0, fontSize: "0.875rem", fontWeight: 500 },
          }}
        />
        <NavigationTracker />
        <SkipLink />
        <RouteAnnouncer />
        <AppMain>
        <Suspense fallback={<PageLoader />}>
          <RouteErrorBoundary>
            <Routes>
          <Route path="/"            element={<LandingPage />} />
          <Route path="/login"       element={<LoginPage />} />
          <Route path="/mobile-auth" element={<MobileAuthPage />} />
          <Route path="/mobile-auth/return" element={<MobileAuthReturnPage />} />
          <Route path="/connect" element={<McpConnectPage />} />
          <Route path="/pricing"     element={<PricingPage />} />
          <Route path="/privacy"     element={<PrivacyPolicyPage />} />
          <Route path="/terms"       element={<TermsOfServicePage />} />
          <Route path="/support"     element={<SupportPage />} />
          <Route path="/ai-assistants" element={<AssistantHelpPage />} />
          <Route path="/faq"         element={<FAQPage />} />
          <Route path="/gift"             element={<GiftPage />} />
          <Route path="/gift/redeem"      element={<RedeemGiftPage />} />
          <Route path="/trial"            element={<TrialInvitePage />} />
          <Route path="/for-pros"         element={<ForProsPage />} />
          <Route path="/payment-success" element={<PaymentSuccessPage />} />
          <Route path="/payment-failure" element={<PaymentFailurePage />} />
          <Route path="/checkout"        element={<CheckoutPage />} />
          <Route path="/plans"           element={<ProtectedRoute><MobilePlansPage /></ProtectedRoute>} />
          <Route path="/homes"                  element={<FsboSearchPage />} />
          <Route path="/my-listing/:propertyId" element={<ProtectedRoute><FsboListingManagerPage /></ProtectedRoute>} />
          <Route path="/for-sale/:propertyId"    element={<FsboListingPage />} />
          <Route path="/transfer/claim/:token" element={<PropertyTransferClaimPage />} />
          <Route path="/successor/:token" element={<SuccessorClaimPage />} />
          <Route path="/successor-claims" element={<ProtectedRoute><SuccessorClaimsPage /></ProtectedRoute>} />
          <Route path="/manage/claim/:token"   element={<PropertyManagerClaimPage />} />

          <Route path="/register"     element={<ProtectedRoute><RegisterPage /></ProtectedRoute>} />
          {/* Free tier now gets 1 property + job/photo/quote access on it, so */}
          {/* dashboard/properties/jobs/quotes are auth-only, not Pro-gated. */}
          <Route path="/dashboard"    element={<ProtectedRoute><DashboardPage /></ProtectedRoute>} />
          <Route path="/contractor-dashboard" element={<ProtectedRoute><ContractorDashboardPage /></ProtectedRoute>} />
          <Route path="/contractors"  element={<ProtectedRoute><ContractorBrowsePage /></ProtectedRoute>} />
          <Route path="/contractor/:id" element={<ProtectedRoute><ContractorPublicPage /></ProtectedRoute>} />
          <Route path="/contractor/profile" element={<ProtectedRoute><ContractorProfilePage /></ProtectedRoute>} />
          <Route path="/contractor/jobber" element={<ProtectedRoute><JobberImportPage /></ProtectedRoute>} />
          <Route path="/properties/new" element={<Navigate to="/dashboard" replace />} />
          <Route path="/properties/:id" element={<ProtectedRoute><PropertyDetailPage /></ProtectedRoute>} />
          <Route path="/properties/:id/verify" element={<ProtectedRoute><VerifyLayout /></ProtectedRoute>}>
            <Route index                  element={<VerifyClaimPage />} />
            <Route path="identity"        element={<VerifyIdentityPage />} />
            <Route path="document"        element={<VerifyDocumentPage />} />
            <Route path="representative"  element={<VerifyRepresentativePage />} />
            <Route path="status"          element={<VerifyStatusPage />} />
            <Route path="expired"         element={<VerifyExpiredPage />} />
            <Route path="contested"       element={<VerifyContestedPage />} />
          </Route>
          <Route path="/properties/:id/systems" element={<ProtectedRoute><SystemAgesPage /></ProtectedRoute>} />
          <Route path="/properties/:id/improvements" element={<ProtectedRoute><ImprovementsRecordPage /></ProtectedRoute>} />
          <Route path="/properties/:id/closeout" element={<ProtectedRoute><JobCloseoutPage /></ProtectedRoute>} />
          <Route path="/properties/:id/move-in" element={<ProtectedRoute><MoveInPlanPage /></ProtectedRoute>} />
          <Route path="/properties/:id/emergency" element={<ProtectedRoute><EmergencyCardPage /></ProtectedRoute>} />
          <Route path="/properties/:id/problem" element={<ProtectedRoute><ProblemHelpPage /></ProtectedRoute>} />
          <Route path="/properties/:id/successor" element={<ProtectedRoute><SuccessorPage /></ProtectedRoute>} />
          <Route path="/jobs"         element={<ProtectedRoute><JobsPage /></ProtectedRoute>} />
          <Route path="/jobs/new"     element={<ProtectedRoute><JobCreatePage /></ProtectedRoute>} />
          <Route path="/quotes/new"   element={<ProtectedRoute><QuoteRequestPage /></ProtectedRoute>} />
          <Route path="/quotes/:id"   element={<ProtectedRoute><QuoteDetailPage /></ProtectedRoute>} />
          <Route path="/settings"     element={<ProtectedRoute><SettingsPage /></ProtectedRoute>} />
          <Route path="/market"       element={<ProtectedRoute><MarketIntelligencePage /></ProtectedRoute>} />
          <Route path="/maintenance"  element={<ProtectedRoute><PredictiveMaintenancePage /></ProtectedRoute>} />
          <Route path="/admin"        element={<ProtectedRoute><AdminDashboardPage /></ProtectedRoute>} />
          <Route path="/onboarding"   element={<Navigate to="/dashboard" replace />} />
          <Route path="/agent-dashboard" element={<Navigate to="/dashboard" replace />} />
          <Route path="/sensors"      element={<ProtectedRoute><SensorPage /></ProtectedRoute>} />
          <Route path="/warranties"   element={<ProtectedRoute><WarrantyWalletPage /></ProtectedRoute>} />
          {/* Insurance Defense and Resale Ready are the only remaining Pro-only pages. */}
          <Route path="/insurance-defense" element={<PaidHomeownerRoute><InsuranceDefensePage /></PaidHomeownerRoute>} />
          <Route path="/resale-ready" element={<PaidHomeownerRoute><ResaleReadyPage /></PaidHomeownerRoute>} />
          <Route path="/recurring/new" element={<ProtectedRoute><RecurringServiceCreatePage /></ProtectedRoute>} />
          <Route path="/recurring/:id" element={<ProtectedRoute><RecurringServiceDetailPage /></ProtectedRoute>} />
          <Route path="/people"        element={<ProtectedRoute><PeoplePage /></ProtectedRoute>} />
          {/* Bid to List is open to Free-tier homeowners too — it's a $0-to-list, */}
          {/* agent-pays-the-fee flow, so it isn't gated behind a Pro subscription. */}
          <Route path="/listing/new"  element={<ProtectedRoute><ListingNewPage /></ProtectedRoute>} />
          <Route path="/listing/:id"  element={<ProtectedRoute><ListingDetailPage /></ProtectedRoute>} />
          <Route path="/agent/marketplace" element={<Navigate to="/agents/browse" replace />} />
          <Route path="/agent/profile" element={<Navigate to="/agents/verify" replace />} />
          <Route path="/agent/:id"    element={<Navigate to="/dashboard" replace />} />
          <Route path="/agents"       element={<Navigate to="/agents/browse" replace />} />

          {/* Bid to List — agent side (A1-A5) */}
          <Route path="/agents/verify"            element={<RealtorRoute><AgentVerifyPage /></RealtorRoute>} />
          <Route path="/agents/browse"             element={<RealtorRoute><AgentListingsPage /></RealtorRoute>} />
          <Route path="/agents/listings/:id/bid"   element={<RealtorRoute><AgentBidFormPage /></RealtorRoute>} />
          <Route path="/agents/bids"               element={<RealtorRoute><AgentBidsPage /></RealtorRoute>} />
          <Route path="/agents/bids/:id"           element={<RealtorRoute><AgentAwardPage /></RealtorRoute>} />
          <Route path="/brokerage"                 element={<RealtorRoute><BrokeragePage /></RealtorRoute>} />

          {/* Demo — public, no auth required */}
          <Route path="/demo"          element={<DemoPage />} />
          <Route path="/demo/:persona" element={<DemoPage />} />

          {/* Buyer's Truth Kit — public free tool */}
          <Route path="/truth-kit" element={<BuyersTruthKitPage />} />

          {/* Sample report — public marketing page */}
          <Route path="/sample-report" element={<SampleReportPage />} />

          {/* Public — no auth required */}
          <Route path="/home-systems"          element={<HomeSystemsEstimatorPage />} />
          <Route path="/check"                 element={<CheckAddressPage />} />
          <Route path="/sell"                  element={<SellPage />} />
          <Route path="/prices"                element={<PriceLookupPage />} />
          <Route path="/instant-forecast"     element={<InstantForecastPage />} />
          <Route path="/verify/:token"          element={<ContractorVerifyPage />} />
          <Route path="/report/:token"         element={<ReportPage />} />
          <Route path="/badge/:token"          element={<BadgePage />} />
          <Route path="/cert/:token"           element={<ScoreCertPage />} />
          <Route path="/verify-record"         element={<VerifyRecordPage />} />
          <Route path="/verify-agent"          element={<VerifyAgentPage />} />
          <Route path="/guide/:token"          element={<SharedHouseGuidePage />} />
          {/* /neighborhood/:zipCode removed — NeighborhoodHealthPage kept in codebase for future re-enable */}
              <Route path="*" element={<NotFoundPage />} />
            </Routes>
          </RouteErrorBoundary>
        </Suspense>
        </AppMain>
      </AuthProvider>
    </ErrorBoundary>
  );
}
