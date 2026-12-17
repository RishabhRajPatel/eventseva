// Shared by global-setup and every spec, so both talk to the same throwaway database.
export const ADMIN_DB_URL = process.env.TEST_ADMIN_DATABASE_URL || 'postgres://postgres:postgres@localhost:5432/postgres';
/**
 * The throwaway database this run owns. Every run drops and recreates it in `global-setup`, with
 * FORCE — so two runs sharing a name do not merely interfere, they terminate each other's
 * connections mid-test and leave the other querying a database that no longer exists. Overridable
 * so a second person (or a second agent) working in this checkout can take a name of their own:
 *
 *   TEST_DB_NAME=eventseva_test_alice pnpm --filter @eventseva/backend test
 *
 * The default is unchanged, so nothing has to be set for the usual case or on CI.
 */
export const TEST_DB_NAME = checkDbName(process.env.TEST_DB_NAME || 'eventseva_test');

/** The name goes into `DROP DATABASE`/`CREATE DATABASE`, which take no parameters. Spell it plainly. */
function checkDbName(name: string): string {
  if (!/^[a-z][a-z0-9_]{0,62}$/.test(name)) throw new Error(`TEST_DB_NAME must be lowercase letters, digits and _ (got "${name}")`);
  return name;
}
export const TEST_DB_URL = ADMIN_DB_URL.replace(/\/[^/]*$/, `/${TEST_DB_NAME}`);

export function useTestEnv() {
  process.env.DATABASE_URL = TEST_DB_URL;
  process.env.JWT_SECRET = 'test-jwt-secret';
  process.env.OTP_PEPPER = 'test-otp-pepper';
  process.env.REVIEW_PHONE = '9000000001';
  process.env.REVIEW_OTP = '123456';
  process.env.RATE_LIMIT_PER_MIN = '10000';
  process.env.AUTH_RATE_LIMIT_PER_MIN = '10000';
  process.env.PAYMENT_PROVIDER = 'fake';
  process.env.BOOKING_SWEEP_SEC = '0';
  process.env.PUSH_DISPATCH = 'off';
  // Like production behind one proxy: tests set X-Forwarded-For to act as different users' IPs.
  process.env.TRUST_PROXY = '1';
  process.env.CLOUDINARY_URL = 'cloudinary://111222333:test-secret@testcloud';
}
