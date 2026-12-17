import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { useTestEnv } from './env';

useTestEnv();

// Imported after the env is set, because config is read when the module is created.
import { AppModule, configureApp } from '../src/app.module';
import { OTP_SENDER, OtpSender } from '../src/auth/otp-sender';
import { Db } from '../src/db/db.service';
import { hashPassword } from '../src/admin/password';
import { newTotpSecret, totpAt } from '../src/admin/totp';
import { CloudinaryService } from '../src/media/cloudinary.service';
import { loadConfig } from '../src/config';
import { PUSH_SENDER, type PushMessage, type PushResult, type PushSender } from '../src/push/push-sender';
import { VendorViewsService } from '../src/analytics/vendor-views.service';

/** Records pushes; tokens listed in `invalid` behave like uninstalled apps. */
export class FakePushSender implements PushSender {
  readonly sent: { token: string; message: PushMessage }[] = [];
  readonly invalid = new Set<string>();
  async send(token: string, message: PushMessage): Promise<PushResult> {
    if (this.invalid.has(token)) return 'invalid_token';
    this.sent.push({ token, message });
    return 'ok';
  }
}

/** Records deletes instead of calling Cloudinary. */
export class FakeCloudinary extends CloudinaryService {
  readonly destroyed: string[] = [];
  async destroy(publicId: string) {
    this.destroyed.push(publicId);
  }
}

/** Captures codes instead of sending SMS, so tests can log in. */
export class FakeOtpSender implements OtpSender {
  readonly sent: { phone: string; code: string }[] = [];
  async send(phone: string, code: string) {
    this.sent.push({ phone, code });
  }
  lastCode(phone: string) {
    return [...this.sent].reverse().find((s) => s.phone === phone)?.code;
  }
}

export interface TestApp {
  app: INestApplication;
  db: Db;
  sms: FakeOtpSender;
  cloudinary: FakeCloudinary;
  push: FakePushSender;
  http: () => ReturnType<typeof request>;
  reset: () => Promise<void>;
  /**
   * Puts the default item categories back.
   *
   * They hang off the vendors table family, so any `TRUNCATE … vendors CASCADE` takes them with it.
   * `reset()` does this already; a spec that truncates on its own has to say so itself.
   */
  restoreItemCategories: () => Promise<void>;
  /** Full send → verify; fails the test unless verify returns `status`. */
  login: (phone: string, app?: 'customer' | 'partner', status?: number) => Promise<request.Response>;
  /**
   * Creates an admin and returns a logged-in token. The admin counts as having just re-entered a 2FA
   * code (sensitive actions work) unless `stepUp` is false; url-security / admin-2fa specs test that part.
   */
  adminLogin: (role?: string, email?: string, stepUp?: boolean) => Promise<string>;
}

/**
 * Empties the tables between tests.
 *
 * `TRUNCATE … CASCADE` takes ACCESS EXCLUSIVE on every table it reaches, one after another. A
 * request from the test before this one that has not quite finished — a notification being written
 * after its response was sent, say — holds row locks in the other order, and the two deadlock:
 * Postgres kills one of them, `reset` throws, and every test after it sees a database that was
 * never emptied (`VENDOR_EXISTS`, `OTP_TOO_SOON`, a stale session). One lost race used to fail
 * twenty suites, which is what made the occasional CI failure look so unlike its cause.
 *
 * So: wait a bounded time for the locks rather than forever, and try again if the wait or a
 * deadlock loses. The straggler finishes in milliseconds, and the second attempt gets the lock.
 */
async function truncateAll(db: Db): Promise<void> {
  // `CASCADE` reaches everything with a foreign key into these, which is almost everything.
  //
  // `risk_signals` is the exception and has to be named: its subject is polymorphic (a user *or* a
  // vendor), so it carries no foreign key at all and CASCADE never finds it. Left out, signals
  // survived `reset()` while the people they were about did not — and the next test's detector run
  // opened cases against vendors that no longer existed. Any future table that identifies its
  // subject by id-without-a-reference needs adding here for the same reason.
  const TABLES = 'otp_requests, sessions, users, admin_users, webhook_events, risk_signals';
  for (let attempt = 0; ; attempt++) {
    try {
      await db.tx(async (client) => {
        await client.query(`SET LOCAL lock_timeout = '4s'`);
        await client.query(`TRUNCATE ${TABLES} CASCADE`);
      });
      return;
    } catch (err) {
      // 40P01 deadlock, 55P03 lock_timeout: both mean "someone else is still holding it".
      const code = (err as { code?: string }).code;
      if (attempt >= 3 || (code !== '40P01' && code !== '55P03')) throw err;
      await new Promise((r) => setTimeout(r, 100 * (attempt + 1)));
    }
  }
}

export async function createTestApp(): Promise<TestApp> {
  const sms = new FakeOtpSender();
  const cloudinary = new FakeCloudinary(loadConfig());
  const push = new FakePushSender();
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(OTP_SENDER)
    .useValue(sms)
    .overrideProvider(CloudinaryService)
    .useValue(cloudinary)
    .overrideProvider(PUSH_SENDER)
    .useValue(push)
    .compile();
  const app = configureApp(moduleRef.createNestApplication({ logger: false, rawBody: true }));
  await app.init();
  const db = app.get(Db);
  const http = () => request(app.getHttpServer());
  // Default item categories hang off vendors' table family, so TRUNCATE … CASCADE empties them: put them back.
  const itemCategories = (await db.query('SELECT key, name_en, name_hi, examples_en, examples_hi, sort_order FROM item_categories WHERE vendor_id IS NULL')).rows;
  /**
   * If they are already gone, this suite cannot restore what it never saw — and every test in it
   * that needs a category will fail several screens later with "cannot read properties of
   * undefined". That happened for real: `admin-intelligence-races` truncated `vendors CASCADE`
   * without putting them back, and the two suites that happened to run next failed in the full
   * suite while passing alone. Fail here instead, pointing at the cause.
   */
  if (!itemCategories.length) {
    throw new Error(
      'item_categories has no defaults left: a previous suite truncated the vendors family without restoring them. '
      + 'Any spec that TRUNCATEs vendors CASCADE must call `t.restoreItemCategories()` afterwards.',
    );
  }
  const restoreItemCategories = async () => {
    for (const c of itemCategories) {
      await db.query(
        `INSERT INTO item_categories (key, name_en, name_hi, examples_en, examples_hi, sort_order) VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT DO NOTHING`,
        [c.key, c.name_en, c.name_hi, c.examples_en, c.examples_hi, c.sort_order],
      );
    }
  };

  return {
    app,
    db,
    sms,
    cloudinary,
    push,
    http,
    reset: async () => {
      sms.sent.length = 0;
      // Opening a vendor's profile counts a view *after* the response has gone out, on purpose: a
      // statistic must never be why a page is slow. That makes it the kind of straggler the comment
      // on `truncateAll` describes — a write still holding row locks when the next test truncates —
      // and fifteen suites open a profile. No run has been seen to lose that race, so this is
      // insurance rather than a fix; it costs nothing when there is nothing in flight.
      await app.get(VendorViewsService).flush();
      await truncateAll(db);
      await restoreItemCategories();
    },
    restoreItemCategories,
    login: async (phone, appName = 'customer', status = 200) => {
      // Each login from its own IP, so tests with many users do not hit the per-IP limit.
      const sent = await http().post('/v1/auth/otp/send').set('X-Forwarded-For', `10.${phone.slice(-6, -4)}.${phone.slice(-4, -2)}.${phone.slice(-2)}`).send({ phone });
      if (sent.status !== 200) throw new Error(`otp/send ${sent.status}: ${JSON.stringify(sent.body)}`);
      return http()
        .post('/v1/auth/otp/verify')
        .send({ phone, code: sms.lastCode(`+91${phone.slice(-10)}`), app: appName })
        .expect(status);
    },
    adminLogin: async (role = 'verifier', email = `${role}@eventseva.test`, stepUp = true) => {
      const secret = newTotpSecret();
      await db.query('INSERT INTO admin_users (email, password_hash, totp_secret, role) VALUES ($1, $2, $3, $4)', [
        email,
        await hashPassword('correct horse battery'),
        secret,
        role,
      ]);
      const res = await http()
        .post('/v1/admin/login')
        .send({ email, password: 'correct horse battery', totp: totpAt(secret) })
        .expect(200);
      if (stepUp) {
        const { ims } = JSON.parse(Buffer.from(res.body.accessToken.split('.')[1], 'base64url').toString());
        await db.query(`UPDATE admin_users SET step_up_until = now() + interval '1 day', step_up_session = $2 WHERE email = $1`, [email, ims]);
      }
      return res.body.accessToken;
    },
  };
}

/** Categories customers see after the migrations: the owner's seven launch categories and wedding cars. */
export const LIVE_CATEGORIES = ['dj', 'decor', 'catering', 'bartan', 'tent', 'planner', 'camera', 'car'];

/** Puts category visibility back as the migrations left it, after a test switched hidden ones on. */
export const restoreLiveCategories = (db: { query: (sql: string, params?: unknown[]) => Promise<unknown> }) =>
  db.query('UPDATE categories SET is_active = (slug = ANY($1))', [LIVE_CATEGORIES]);
