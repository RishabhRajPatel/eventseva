// Budget planner and checklist: what a customer writes down before anyone is booked.
//
// Two things are worth more than the CRUD here. First, ownership: everything hangs off an event, so
// a single wrong join would hand one customer another's wedding — every endpoint is pointed at a
// stranger's event and expected to say the same thing it says about a uuid that does not exist.
// Second, the booking shadow: a real booking appears in the plan automatically, must never appear
// twice, and must fall to zero when it is cancelled.
import { todayIst } from '../src/bookings/booking.rules';
import { BookingsService } from '../src/bookings/bookings.service';
import { signParams } from '../src/media/cloudinary.service';
import { createTestApp, TestApp } from './helpers';

describe('event planning', () => {
  let t: TestApp;
  let cityId: number;

  beforeAll(async () => {
    t = await createTestApp();
    cityId = (await t.db.one(t.db, `SELECT id FROM cities WHERE name = 'Prayagraj'`)).id;
  });
  afterAll(() => t.app.close());
  beforeEach(() => t.reset());

  const as = (token: string) => ({
    get: (url: string) => t.http().get(url).set('Authorization', `Bearer ${token}`),
    post: (url: string, body: object = {}) => t.http().post(url).set('Authorization', `Bearer ${token}`).send(body),
    patch: (url: string, body: object = {}) => t.http().patch(url).set('Authorization', `Bearer ${token}`).send(body),
    del: (url: string) => t.http().delete(url).set('Authorization', `Bearer ${token}`),
  });

  const customer = async (phone: string) => {
    const token = (await t.login(phone)).body.accessToken;
    const event = (await as(token).post('/v1/events', { title: 'Shaadi', eventType: 'wedding', eventDate: '2027-03-10', cityId }).expect(201)).body;
    return { token, eventId: event.id as string };
  };

  describe('budget', () => {
    it('starts empty, and says "no budget" rather than "nothing left"', async () => {
      const c = await customer('9811111111');
      const b = (await as(c.token).get(`/v1/events/${c.eventId}/budget`).expect(200)).body;
      expect(b).toMatchObject({ budgetPaise: null, remainingPaise: null, actualPaise: 0, overBudget: false, lines: 0, categories: [] });
    });

    it('adds headings, refuses the same heading twice, and totals the lines under each', async () => {
      const c = await customer('9811111111');
      const tent = (await as(c.token).post(`/v1/events/${c.eventId}/budget/categories`, { name: 'Tent', limitPaise: 50_000 }).expect(201)).body;
      await as(c.token).post(`/v1/events/${c.eventId}/budget/categories`, { name: 'Tent' }).expect(409);

      await as(c.token).post(`/v1/events/${c.eventId}/expenses`, { title: 'Shamiyana', categoryId: tent.id, estimatedPaise: 30_000, actualPaise: 32_000, paidPaise: 10_000 }).expect(201);
      await as(c.token).post(`/v1/events/${c.eventId}/expenses`, { title: 'Kursi', categoryId: tent.id, actualPaise: 25_000 }).expect(201);

      const b = (await as(c.token).get(`/v1/events/${c.eventId}/budget`).expect(200)).body;
      expect(b.actualPaise).toBe(57_000);
      expect(b.paidPaise).toBe(10_000);
      expect(b.pendingPaise).toBe(47_000);
      expect(b.categories[0]).toMatchObject({ name: 'Tent', limitPaise: 50_000, actualPaise: 57_000, lines: 2, overBudget: true });
    });

    it('counts over budget against the event total, which the customer sets on the event', async () => {
      const c = await customer('9811111111');
      await t.db.query(`UPDATE events SET budget_paise = 100000 WHERE id = $1`, [c.eventId]);
      await as(c.token).post(`/v1/events/${c.eventId}/expenses`, { title: 'Caterer', actualPaise: 60_000 }).expect(201);
      let b = (await as(c.token).get(`/v1/events/${c.eventId}/budget`).expect(200)).body;
      expect(b).toMatchObject({ budgetPaise: 100_000, remainingPaise: 40_000, overBudget: false });

      await as(c.token).post(`/v1/events/${c.eventId}/expenses`, { title: 'Band', actualPaise: 70_000 }).expect(201);
      b = (await as(c.token).get(`/v1/events/${c.eventId}/budget`).expect(200)).body;
      expect(b).toMatchObject({ remainingPaise: -30_000, overBudget: true });
    });

    it('refuses paying more than the thing costs, and never stores it', async () => {
      const c = await customer('9811111111');
      const res = await as(c.token).post(`/v1/events/${c.eventId}/expenses`, { title: 'Dhol', actualPaise: 5_000, paidPaise: 9_000 }).expect(400);
      expect(res.body.error.code).toBe('PAID_TOO_MUCH');
      expect((await t.db.query('SELECT 1 FROM event_expenses')).rowCount).toBe(0);
    });

    it('a heading can be removed without taking its lines with it', async () => {
      const c = await customer('9811111111');
      const cat = (await as(c.token).post(`/v1/events/${c.eventId}/budget/categories`, { name: 'Decoration' }).expect(201)).body;
      await as(c.token).post(`/v1/events/${c.eventId}/expenses`, { title: 'Flowers', categoryId: cat.id, actualPaise: 4_000 }).expect(201);
      await as(c.token).del(`/v1/budget/categories/${cat.id}`).expect(204);

      const b = (await as(c.token).get(`/v1/events/${c.eventId}/budget`).expect(200)).body;
      expect(b.categories).toHaveLength(0);
      expect(b.actualPaise).toBe(4_000);
    });

    it('rejects a heading that belongs to another event', async () => {
      const c = await customer('9811111111');
      const second = (await as(c.token).post('/v1/events', { title: 'Birthday', eventType: 'birthday', eventDate: '2027-05-01', cityId }).expect(201)).body;
      const cat = (await as(c.token).post(`/v1/events/${second.id}/budget/categories`, { name: 'Cake' }).expect(201)).body;
      const res = await as(c.token).post(`/v1/events/${c.eventId}/expenses`, { title: 'Cake', categoryId: cat.id }).expect(400);
      expect(res.body.error.code).toBe('CATEGORY_NOT_FOUND');
    });

    it('pages a long list', async () => {
      const c = await customer('9811111111');
      // Rows go in through SQL, not through 55 requests: the write throttle on this endpoint is a
      // real protection and the test should not need it loosened to make its point about paging.
      await t.db.query(
        `INSERT INTO event_expenses (event_id, title, actual_paise)
         SELECT $1, 'Line ' || g, 100 FROM generate_series(1, 55) g`,
        [c.eventId],
      );
      const first = (await as(c.token).get(`/v1/events/${c.eventId}/expenses`).expect(200)).body;
      expect(first.items).toHaveLength(50);
      expect(first.hasMore).toBe(true);
      const second = (await as(c.token).get(`/v1/events/${c.eventId}/expenses?page=2`).expect(200)).body;
      expect(second.items).toHaveLength(5);
      expect(second.hasMore).toBe(false);
    });
  });

  /**
   * The one thing people actually do with a wedding expense is photograph the slip, and Phase A
   * gave them a budget book with nothing to pin to it.
   */
  describe('the receipt on an expense', () => {
    /** What Cloudinary returns for an upload signed with the test secret, in a customer's folder. */
    const signed = (userId: string, name = 'slip') => {
      const publicId = `eventseva/customers/${userId}/answers/${name}`;
      return { publicId, version: 1, signature: signParams({ public_id: publicId, version: 1 }, 'test-secret') };
    };
    const userIdOf = async (phone: string) =>
      (await t.db.one<{ id: string }>(t.db, 'SELECT id FROM users WHERE phone = $1', [phone]))!.id;

    it('is attached when the expense is written down, and comes back with it', async () => {
      const c = await customer('9811111111');
      const me = await userIdOf('+919811111111');
      const e = (await as(c.token).post(`/v1/events/${c.eventId}/expenses`, {
        title: 'Halwai', actualPaise: 40_000, receipt: signed(me),
      }).expect(201)).body;
      expect(e.receiptPhotoId).toBe(`eventseva/customers/${me}/answers/slip`);

      const list = (await as(c.token).get(`/v1/events/${c.eventId}/expenses`).expect(200)).body;
      expect(list.items[0].receiptPhotoId).toBe(e.receiptPhotoId);
    });

    it('can be added later, replaced, and taken off again', async () => {
      const c = await customer('9811111111');
      const me = await userIdOf('+919811111111');
      const e = (await as(c.token).post(`/v1/events/${c.eventId}/expenses`, { title: 'Halwai', actualPaise: 40_000 }).expect(201)).body;
      expect(e.receiptPhotoId).toBeNull();

      const added = (await as(c.token).patch(`/v1/expenses/${e.id}`, { receipt: signed(me, 'first') }).expect(200)).body;
      expect(added.receiptPhotoId).toMatch(/first$/);
      // A second photo of the same slip is a correction, so it replaces rather than piles up.
      const replaced = (await as(c.token).patch(`/v1/expenses/${e.id}`, { receipt: signed(me, 'second') }).expect(200)).body;
      expect(replaced.receiptPhotoId).toMatch(/second$/);

      const cleared = (await as(c.token).patch(`/v1/expenses/${e.id}`, { receipt: null }).expect(200)).body;
      expect(cleared.receiptPhotoId).toBeNull();
    });

    /** Leaving the field out is not the same as sending null, and must not wipe the photo. */
    it('survives an edit that does not mention it', async () => {
      const c = await customer('9811111111');
      const me = await userIdOf('+919811111111');
      const e = (await as(c.token).post(`/v1/events/${c.eventId}/expenses`, { title: 'Halwai', receipt: signed(me) }).expect(201)).body;
      const after = (await as(c.token).patch(`/v1/expenses/${e.id}`, { title: 'Halwai — final' }).expect(200)).body;
      expect(after.receiptPhotoId).toBe(e.receiptPhotoId);
    });

    /** Without this a customer could point their expense at a file that is not theirs. */
    it('refuses a photo from somebody else’s folder', async () => {
      const mine = await customer('9811111111');
      const stranger = await userIdOf('+919811111111');
      const other = await customer('9822222222');
      const theirs = await userIdOf('+919822222222');
      expect(stranger).not.toBe(theirs);

      const err = (await as(mine.token).post(`/v1/events/${mine.eventId}/expenses`, {
        title: 'Halwai', receipt: signed(theirs),
      }).expect(403)).body.error;
      expect(err.code).toBe('UPLOAD_INVALID');
      expect((await t.db.query('SELECT 1 FROM event_expenses')).rowCount).toBe(0);
      expect(other.eventId).toBeTruthy();
    });

    it('refuses an id that Cloudinary never signed', async () => {
      const c = await customer('9811111111');
      const me = await userIdOf('+919811111111');
      const forged = { publicId: `eventseva/customers/${me}/answers/slip`, version: 1, signature: 'a'.repeat(40) };
      await as(c.token).post(`/v1/events/${c.eventId}/expenses`, { title: 'Halwai', receipt: forged }).expect(403);
    });
  });

  describe('bookings appear in the plan by themselves', () => {
    const vendorWithService = async (phone: string) => {
      const token = (await t.login(phone, 'partner')).body.accessToken;
      await t.db.query(`UPDATE categories SET is_active = true WHERE slug = 'dj'`);
      const catId = (await t.db.one(t.db, `SELECT id FROM categories WHERE slug = 'dj'`)).id;
      const id = (await as(token).post('/v1/partner/vendor', { businessName: 'Sound Works', categoryId: catId, cityId, area: 'Civil Lines' }).expect(201)).body.id;
      await t.db.query(`UPDATE vendors SET status = 'approved', approved_at = now() WHERE id = $1`, [id]);
      const service = (await as(token).post('/v1/partner/services', { title: 'DJ night', pricePaise: 40_000, unit: 'per_event' }).expect(201)).body;
      return { token, id, serviceId: service.id as string };
    };

    it('a booking becomes one expense line, and stays one however often the budget is read', async () => {
      const c = await customer('9811111111');
      const v = await vendorWithService('9822222222');
      await as(c.token).post('/v1/bookings', { eventId: c.eventId, vendorId: v.id, serviceId: v.serviceId, slot: 'full' }).expect(201);

      const first = (await as(c.token).get(`/v1/events/${c.eventId}/budget`).expect(200)).body;
      expect(first.actualPaise).toBe(40_000);
      expect(first.lines).toBe(1);

      await as(c.token).get(`/v1/events/${c.eventId}/budget`).expect(200);
      await as(c.token).get(`/v1/events/${c.eventId}/budget`).expect(200);
      const again = (await as(c.token).get(`/v1/events/${c.eventId}/budget`).expect(200)).body;
      expect(again.lines).toBe(1);
      expect((await t.db.query('SELECT 1 FROM event_expenses')).rowCount).toBe(1);
    });

    it('the line is marked as a booking and its money cannot be edited by hand', async () => {
      const c = await customer('9811111111');
      const v = await vendorWithService('9822222222');
      await as(c.token).post('/v1/bookings', { eventId: c.eventId, vendorId: v.id, serviceId: v.serviceId, slot: 'full' }).expect(201);
      await as(c.token).get(`/v1/events/${c.eventId}/budget`).expect(200);

      const line = (await as(c.token).get(`/v1/events/${c.eventId}/expenses`).expect(200)).body.items[0];
      expect(line.fromBooking).toBe(true);

      const res = await as(c.token).patch(`/v1/expenses/${line.id}`, { actualPaise: 1 }).expect(409);
      expect(res.body.error.code).toBe('EXPENSE_FROM_BOOKING');
      // The title is the vendor's, and renaming it is harmless, so that stays allowed.
      await as(c.token).patch(`/v1/expenses/${line.id}`, { title: 'DJ for sangeet' }).expect(200);
      await as(c.token).del(`/v1/expenses/${line.id}`).expect(404);
    });

    it('a cancelled booking falls out of the total instead of leaving a ghost', async () => {
      const c = await customer('9811111111');
      const v = await vendorWithService('9822222222');
      const booking = (await as(c.token).post('/v1/bookings', { eventId: c.eventId, vendorId: v.id, serviceId: v.serviceId, slot: 'full' }).expect(201)).body;
      expect((await as(c.token).get(`/v1/events/${c.eventId}/budget`).expect(200)).body.actualPaise).toBe(40_000);

      await as(c.token).post(`/v1/bookings/${booking.id}/cancel`, { reason: 'Plan changed' }).expect(200);
      const after = (await as(c.token).get(`/v1/events/${c.eventId}/budget`).expect(200)).body;
      expect(after.actualPaise).toBe(0);
      expect(after.lines).toBe(1);
    });
  });

  describe('checklist', () => {
    it('offers a starting list once, and refuses to overwrite one that exists', async () => {
      const c = await customer('9811111111');
      const empty = (await as(c.token).get(`/v1/events/${c.eventId}/checklist`).expect(200)).body;
      expect(empty).toMatchObject({ total: 0, canSeedStarter: true });

      const seeded = (await as(c.token).post(`/v1/events/${c.eventId}/checklist/starter`).expect(201)).body;
      expect(seeded.added).toBeGreaterThan(0);

      const res = await as(c.token).post(`/v1/events/${c.eventId}/checklist/starter`).expect(409);
      expect(res.body.error.code).toBe('CHECKLIST_NOT_EMPTY');

      const list = (await as(c.token).get(`/v1/events/${c.eventId}/checklist`).expect(200)).body;
      expect(list.total).toBe(seeded.added);
      expect(list.canSeedStarter).toBe(false);
      // Due a week before the wedding, not on the day.
      expect(list.items[0].dueOn).toBe('2027-03-03');
    });

    it('ticks off, counts what is left, and does not move the tick when ticked again', async () => {
      const c = await customer('9811111111');
      const task = (await as(c.token).post(`/v1/events/${c.eventId}/tasks`, { title: 'Book the halwai', priority: 'high', dueOn: '2027-03-01' }).expect(201)).body;
      await as(c.token).post(`/v1/events/${c.eventId}/tasks`, { title: 'Confirm guests' }).expect(201);

      const first = (await as(c.token).patch(`/v1/tasks/${task.id}`, { done: true }).expect(200)).body;
      expect(first.done).toBe(true);
      const again = (await as(c.token).patch(`/v1/tasks/${task.id}`, { done: true }).expect(200)).body;
      expect(again.doneAt).toBe(first.doneAt);

      const list = (await as(c.token).get(`/v1/events/${c.eventId}/checklist`).expect(200)).body;
      expect(list).toMatchObject({ total: 2, done: 1, pending: 1 });

      const back = (await as(c.token).patch(`/v1/tasks/${task.id}`, { done: false }).expect(200)).body;
      expect(back.done).toBe(false);
    });

    it('marks a task overdue only once its day has passed and it is still open', async () => {
      const c = await customer('9811111111');
      const past = (await as(c.token).post(`/v1/events/${c.eventId}/tasks`, { title: 'Pay advance', dueOn: '2020-01-01' }).expect(201)).body;
      await as(c.token).post(`/v1/events/${c.eventId}/tasks`, { title: 'Later', dueOn: '2099-01-01' }).expect(201);

      let list = (await as(c.token).get(`/v1/events/${c.eventId}/checklist`).expect(200)).body;
      expect(list.overdue).toBe(1);

      await as(c.token).patch(`/v1/tasks/${past.id}`, { done: true }).expect(200);
      list = (await as(c.token).get(`/v1/events/${c.eventId}/checklist`).expect(200)).body;
      expect(list.overdue).toBe(0);
    });

    it('edits and deletes a task', async () => {
      const c = await customer('9811111111');
      const task = (await as(c.token).post(`/v1/events/${c.eventId}/tasks`, { title: 'Call the tent wala' }).expect(201)).body;
      const edited = (await as(c.token).patch(`/v1/tasks/${task.id}`, { title: 'Call Sharma tent house', priority: 'high', note: 'Ask for 200 chairs' }).expect(200)).body;
      expect(edited).toMatchObject({ title: 'Call Sharma tent house', priority: 'high', note: 'Ask for 200 chairs' });
      await as(c.token).del(`/v1/tasks/${task.id}`).expect(204);
      await as(c.token).del(`/v1/tasks/${task.id}`).expect(404);
    });
  });

  /**
   * `reminded_at` and the index behind it existed from Phase A's first migration, with a comment
   * describing a sweep nobody had written — so nothing ever wrote the column and a checklist was a
   * list you had to remember to look at. From the database that looks exactly like a reminder
   * feature that works.
   */
  describe('the checklist reminds you, once', () => {
    const bookings = () => t.app.get(BookingsService);
    /** The sweep only pushes after 5 pm IST; these tests ask it at a fixed evening instant. */
    const evening = (day: string) => new Date(`${day}T13:00:00Z`); // 18:30 IST
    const task = (c: { token: string; eventId: string }, body: object) =>
      as(c.token).post(`/v1/events/${c.eventId}/tasks`, body);
    const reminders = async (userPhone: string) =>
      (await t.db.one<{ n: number }>(
        t.db,
        `SELECT count(*)::int AS n FROM notifications n JOIN users u ON u.id = n.user_id
          WHERE u.phone = $1 AND n.kind = 'task_reminder'`,
        [userPhone],
      ))!.n;

    it('pushes a task the day it falls due, and one that is already late', async () => {
      const c = await customer('9811111111');
      await task(c, { title: 'Tent book karein', dueOn: todayIst() }).expect(201);
      await task(c, { title: 'Halwai ko advance dein', dueOn: '2026-01-01' }).expect(201);
      await task(c, { title: 'Baad mein', dueOn: '2027-03-01' }).expect(201);

      expect(await bookings().remindDueTasks(evening(todayIst()))).toBe(2);
      expect(await reminders('+919811111111')).toBe(2);
    });

    /** Three weeks of hourly nagging is how a person turns notifications off for good. */
    it('does not push the same task again, however often the sweep runs', async () => {
      const c = await customer('9811111111');
      await task(c, { title: 'Tent book karein', dueOn: '2026-01-01' }).expect(201);

      expect(await bookings().remindDueTasks(evening(todayIst()))).toBe(1);
      expect(await bookings().remindDueTasks(evening(todayIst()))).toBe(0);
      expect(await reminders('+919811111111')).toBe(1);
    });

    it('leaves a ticked-off task alone', async () => {
      const c = await customer('9811111111');
      const t1 = (await task(c, { title: 'Tent book karein', dueOn: '2026-01-01' }).expect(201)).body;
      await as(c.token).patch(`/v1/tasks/${t1.id}`, { done: true }).expect(200);

      expect(await bookings().remindDueTasks(evening(todayIst()))).toBe(0);
      expect(await reminders('+919811111111')).toBe(0);
    });

    /** "Book the tent" the week after the wedding is noise with a bad taste. */
    it('says nothing about an event that has already happened', async () => {
      const c = await customer('9811111111');
      await task(c, { title: 'Tent book karein', dueOn: '2026-01-01' }).expect(201);
      await t.db.query(`UPDATE events SET event_date = '2026-02-01' WHERE id = $1`, [c.eventId]);

      expect(await bookings().remindDueTasks(evening(todayIst()))).toBe(0);
      expect(await reminders('+919811111111')).toBe(0);
    });

    it('says nothing at three in the morning', async () => {
      const c = await customer('9811111111');
      await task(c, { title: 'Tent book karein', dueOn: '2026-01-01' }).expect(201);
      // 03:30 IST — before the one hour of day this product pushes non-urgent things.
      expect(await bookings().remindDueTasks(new Date(`${todayIst()}T22:00:00Z`))).toBe(0);
      expect(await reminders('+919811111111')).toBe(0);
    });

    it('reminds the event owner and nobody else', async () => {
      const mine = await customer('9811111111');
      const theirs = await customer('9822222222');
      await task(mine, { title: 'Tent book karein', dueOn: '2026-01-01' }).expect(201);

      await bookings().remindDueTasks(evening(todayIst()));
      expect(await reminders('+919811111111')).toBe(1);
      expect(await reminders('+919822222222')).toBe(0);
    });

    /** Tapping it should open the list it is about, not the event's overview. */
    it('points at the checklist it came from', async () => {
      const c = await customer('9811111111');
      await task(c, { title: 'Tent book karein', dueOn: '2026-01-01' }).expect(201);
      await bookings().remindDueTasks(evening(todayIst()));

      const note = await t.db.one<{ data: { eventId?: string } }>(
        t.db, `SELECT data FROM notifications WHERE kind = 'task_reminder' LIMIT 1`,
      );
      expect(note!.data.eventId).toBe(c.eventId);
    });

    it('is reached by the sweep, which is the only scheduler this app has', async () => {
      const c = await customer('9811111111');
      await task(c, { title: 'Tent book karein', dueOn: '2026-01-01' }).expect(201);
      const result = await bookings().sweep(evening(todayIst()));
      expect(result.tasks).toBe(1);
    });
  });

  describe('one customer can never reach another customer\'s plan', () => {
    it('answers the same way for a stranger as for a uuid that does not exist', async () => {
      const mine = await customer('9811111111');
      const theirs = await customer('9833333333');

      const cat = (await as(mine.token).post(`/v1/events/${mine.eventId}/budget/categories`, { name: 'Tent' }).expect(201)).body;
      const expense = (await as(mine.token).post(`/v1/events/${mine.eventId}/expenses`, { title: 'Shamiyana', actualPaise: 1_000 }).expect(201)).body;
      const task = (await as(mine.token).post(`/v1/events/${mine.eventId}/tasks`, { title: 'Book the tent' }).expect(201)).body;

      const nobody = '00000000-0000-4000-8000-000000000000';
      for (const token of [theirs.token]) {
        await as(token).get(`/v1/events/${mine.eventId}/budget`).expect(404);
        await as(token).get(`/v1/events/${mine.eventId}/expenses`).expect(404);
        await as(token).get(`/v1/events/${mine.eventId}/checklist`).expect(404);
        await as(token).post(`/v1/events/${mine.eventId}/expenses`, { title: 'Sneaky' }).expect(404);
        await as(token).post(`/v1/events/${mine.eventId}/tasks`, { title: 'Sneaky' }).expect(404);
        await as(token).post(`/v1/events/${mine.eventId}/checklist/starter`).expect(404);
        await as(token).patch(`/v1/expenses/${expense.id}`, { title: 'Mine now' }).expect(404);
        await as(token).del(`/v1/expenses/${expense.id}`).expect(404);
        await as(token).patch(`/v1/tasks/${task.id}`, { done: true }).expect(404);
        await as(token).del(`/v1/tasks/${task.id}`).expect(404);
        await as(token).patch(`/v1/budget/categories/${cat.id}`, { name: 'Mine' }).expect(404);
        await as(token).del(`/v1/budget/categories/${cat.id}`).expect(404);
      }
      // A uuid nobody owns gets the identical answer, so the 404 reveals nothing about what exists.
      await as(theirs.token).get(`/v1/events/${nobody}/budget`).expect(404);

      // And nothing was actually touched.
      expect((await t.db.query('SELECT 1 FROM event_expenses WHERE id = $1', [expense.id])).rowCount).toBe(1);
      expect((await t.db.one(t.db, 'SELECT title FROM event_tasks WHERE id = $1', [task.id]))!.title).toBe('Book the tent');
    });

    it('needs a login at all', async () => {
      const mine = await customer('9811111111');
      await t.http().get(`/v1/events/${mine.eventId}/budget`).expect(401);
      await t.http().post(`/v1/events/${mine.eventId}/tasks`).send({ title: 'x' }).expect(401);
    });
  });
});
