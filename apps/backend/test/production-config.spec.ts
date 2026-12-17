// The settings that are dangerous because they fail quietly. Everything checked here would let the
// server start, look healthy, and be wrong in a way nobody notices until money or a vendor is lost:
// test payment keys in production take no money while every booking reads as paid, live keys on a
// test box charge real cards, and a missing Cloudinary URL turns every upload into a 503 that only
// the first vendor to onboard discovers.
//
// No network, no database: this is `loadConfig` on its own, which is what boots the server.
import { loadConfig } from '../src/config';

const base = {
  DATABASE_URL: 'postgres://x/y',
  JWT_SECRET: 'a'.repeat(40),
  OTP_PEPPER: 'b'.repeat(40),
};

/** The least that gets past the other production guards, so each test fails for its own reason. */
const prod = {
  ...base,
  NODE_ENV: 'production',
  OTP_PROVIDER: 'msg91',
  MSG91_AUTH_KEY: 'k',
  MSG91_TEMPLATE_ID: 't',
  BANK_DETAILS_KEY: Buffer.alloc(32, 7).toString('base64'),
  CLOUDINARY_URL: 'cloudinary://key:secret@cloud',
  PAYMENT_PROVIDER: 'razorpay',
  RAZORPAY_KEY_ID: 'rzp_live_abc123',
  RAZORPAY_KEY_SECRET: 's',
  RAZORPAY_WEBHOOK_SECRET: 'w',
};

describe('payment keys', () => {
  it('production refuses a test key, which would take no money at all', () => {
    expect(() => loadConfig({ ...prod, RAZORPAY_KEY_ID: 'rzp_test_abc123' })).toThrow(/test key/);
  });

  it('production accepts a live key', () => {
    expect(loadConfig(prod).razorpayKeyId).toBe('rzp_live_abc123');
    expect(loadConfig(prod).paymentProvider).toBe('razorpay');
  });

  it('a live key outside production needs someone to say so on purpose', () => {
    const staging = { ...prod, NODE_ENV: 'development' };
    expect(() => loadConfig(staging)).toThrow(/Real money would move/);
    expect(loadConfig({ ...staging, ALLOW_LIVE_PAYMENTS: 'yes' }).razorpayKeyId).toBe('rzp_live_abc123');
  });

  it('a test key outside production is the ordinary way to rehearse, and needs no flag', () => {
    const staging = { ...base, PAYMENT_PROVIDER: 'razorpay', RAZORPAY_KEY_ID: 'rzp_test_abc123', RAZORPAY_KEY_SECRET: 's', RAZORPAY_WEBHOOK_SECRET: 'w' };
    expect(loadConfig(staging).razorpayKeyId).toBe('rzp_test_abc123');
  });

  it('a key that is neither is a typo, not a mode', () => {
    expect(() => loadConfig({ ...prod, RAZORPAY_KEY_ID: 'abc123' })).toThrow(/rzp_live_ or rzp_test_/);
  });

  it('production still refuses the fake gateway', () => {
    expect(() => loadConfig({ ...prod, PAYMENT_PROVIDER: 'fake' })).toThrow(/development only/);
  });
});

describe('media storage', () => {
  it('production without a Cloudinary URL is refused, rather than 503ing every upload later', () => {
    const { CLOUDINARY_URL: _unset, ...withoutCloudinary } = prod;
    expect(() => loadConfig(withoutCloudinary)).toThrow(/CLOUDINARY_URL is required/);
  });

  it('production still refuses local storage, whose disk is lost on restart', () => {
    expect(() => loadConfig({ ...prod, MEDIA_STORAGE: 'local' })).toThrow(/development only/);
  });

  it('development may leave it unset; uploads then answer UPLOAD_NOT_CONFIGURED', () => {
    expect(loadConfig(base).cloudinary).toBeUndefined();
    expect(loadConfig(base).mediaStorage).toBe('cloudinary');
  });

  it('a malformed Cloudinary URL is caught at boot', () => {
    expect(() => loadConfig({ ...prod, CLOUDINARY_URL: 'https://cloudinary.com/whatever' })).toThrow(/cloudinary:\/\//);
  });
});
