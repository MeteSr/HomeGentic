/**
 * The values vite.config.ts `define`s on `process.env`. Vite replaces each read
 * with its value at build time, so only these exist in the browser
 * (__tests__/ci/envDefines.test.ts keeps this list and the reads in step).
 */
declare namespace NodeJS {
  interface ProcessEnv {
    AGENT_CANISTER_ID?: string;
    AI_PROXY_CANISTER_ID?: string;
    AUTH_CANISTER_ID?: string;
    BILLS_CANISTER_ID?: string;
    CONTRACTOR_CANISTER_ID?: string;
    DFX_NETWORK?: string;
    FEE_CANISTER_ID?: string;
    II_DERIVATION_ORIGIN?: string;
    INTERNET_IDENTITY_CANISTER_ID?: string;
    JOB_CANISTER_ID?: string;
    LISTING_CANISTER_ID?: string;
    LOCAL_IC_HOST?: string;
    LOCAL_IC_ROOT_KEY?: string;
    MAINTENANCE_CANISTER_ID?: string;
    MARKET_CANISTER_ID?: string;
    MONITORING_CANISTER_ID?: string;
    PAYMENT_CANISTER_ID?: string;
    PHOTO_CANISTER_ID?: string;
    PROPERTY_CANISTER_ID?: string;
    QUOTE_CANISTER_ID?: string;
    RECURRING_CANISTER_ID?: string;
    REFERRALS_CANISTER_ID?: string;
    REPORT_CANISTER_ID?: string;
    SENSOR_CANISTER_ID?: string;
  }
}
