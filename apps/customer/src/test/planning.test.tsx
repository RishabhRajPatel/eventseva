// Budget and checklist screens, Phase A.
//
// What is worth testing here is not that the screens render — it is the two promises they make:
// the money shown is the server's own arithmetic and never the phone's, and a line that mirrors a
// booking offers exactly what the API will accept (a rename) and nothing it will refuse (its
// amounts, and deletion).
import { screen, userEvent, waitFor } from '@testing-library/react-native';
import { rupees } from '@eventseva/app-shared';
import BudgetScreen from '../app/event/[id]/budget';
import ChecklistScreen from '../app/event/[id]/checklist';
import { api, type BudgetSummary, type Checklist, type Expense } from '../lib/api';
import { renderApp } from './render';

jest.mock('../lib/api', () => require('./mockApi').mockApiModule());

beforeEach(() => jest.clearAllMocks());

const mockedApi = api as unknown as Record<string, jest.Mock>;
const Stub = () => null;
/** The label the shared ErrorState puts on its retry button. */
const RETRY = 'Try again';

const budgetOf = (over: Partial<BudgetSummary> = {}): BudgetSummary => ({
  eventId: 'e1',
  budgetPaise: 10_000_00,
  estimatedPaise: 6_000_00,
  actualPaise: 7_500_00,
  paidPaise: 2_000_00,
  pendingPaise: 5_500_00,
  remainingPaise: 2_500_00,
  overBudget: false,
  lines: 2,
  categories: [
    { id: 'c1', name: 'Tent', limitPaise: 5_000_00, estimatedPaise: 4_000_00, actualPaise: 4_500_00, paidPaise: 1_000_00, lines: 1, sortOrder: 0, overBudget: false },
  ],
  ...over,
});

const expenseOf = (over: Partial<Expense> = {}): Expense => ({
  id: 'x1', title: 'Shamiyana', categoryId: 'c1', categoryName: 'Tent',
  estimatedPaise: 4_000_00, actualPaise: 4_500_00, paidPaise: 1_000_00,
  spentOn: '2027-03-01', vendorId: null, bookingId: null, fromBooking: false, note: null, receiptPhotoId: null,
  ...over,
});

const renderBudget = () =>
  renderApp({ 'event/[id]/budget': BudgetScreen, index: Stub }, '/event/e1/budget');

describe('budget screen', () => {

  it('shows the server\'s totals, and does not add the list up itself', async () => {
    // The list deliberately disagrees with the summary. The screen must print the summary.
    mockedApi.budget.mockResolvedValue(budgetOf());
    mockedApi.expenses.mockResolvedValue({ items: [expenseOf({ actualPaise: 1 })], page: 1, hasMore: false });

    await renderBudget();

    await waitFor(() => expect(screen.getByText(rupees(7_500_00))).toBeTruthy());
    expect(screen.getByText(rupees(2_000_00))).toBeTruthy();   // paid
    expect(screen.getByText(rupees(5_500_00))).toBeTruthy();   // still to pay
    // The line itself is still shown with its own amount — it just never becomes the total. Adding
    // the list up on the phone would have printed ₹0.01 at the top instead of the server's ₹7,500.
    expect(screen.getByText(rupees(1))).toBeTruthy();
  });

  it('says "no budget" rather than "nothing left" when no total was set', async () => {
    mockedApi.budget.mockResolvedValue(budgetOf({ budgetPaise: null, remainingPaise: null }));
    mockedApi.expenses.mockResolvedValue({ items: [], page: 1, hasMore: false });

    await renderBudget();

    await waitFor(() => expect(screen.getByText(/Set a total budget/i)).toBeTruthy());
    expect(screen.queryByText(/Remaining/i)).toBeNull();
  });

  it('shows how far over budget it has gone', async () => {
    mockedApi.budget.mockResolvedValue(budgetOf({ actualPaise: 12_000_00, remainingPaise: -2_000_00, overBudget: true }));
    mockedApi.expenses.mockResolvedValue({ items: [], page: 1, hasMore: false });

    await renderBudget();

    await waitFor(() => expect(screen.getByText(`Over budget by ${rupees(2_000_00)}`)).toBeTruthy());
  });

  it('offers a rename on a booking line but no delete, because that is what the API allows', async () => {
    mockedApi.budget.mockResolvedValue(budgetOf());
    mockedApi.expenses.mockResolvedValue({
      items: [expenseOf({ id: 'b1', title: 'Sound Works', bookingId: 'bk1', fromBooking: true })],
      page: 1, hasMore: false,
    });

    await renderBudget();

    await waitFor(() => expect(screen.getByText('Sound Works')).toBeTruthy());
    expect(screen.getByText(/From a booking/)).toBeTruthy();
    // Edit stays: PATCH {title} is accepted. Delete goes: the API answers 404.
    expect(screen.getAllByText('Edit expense').length).toBeGreaterThan(0);
    expect(screen.queryByText('Delete expense')).toBeNull();
  });

  it('locks the amounts on a booking line and sends only what the server accepts', async () => {
    mockedApi.budget.mockResolvedValue(budgetOf());
    mockedApi.expenses.mockResolvedValue({
      items: [expenseOf({ id: 'b1', title: 'Sound Works', bookingId: 'bk1', fromBooking: true })],
      page: 1, hasMore: false,
    });
    mockedApi.updateExpense.mockResolvedValue(expenseOf({ id: 'b1', title: 'DJ for sangeet' }));

    await renderBudget();
    const user = userEvent.setup();

    await waitFor(() => expect(screen.getByText('Sound Works')).toBeTruthy());
    await user.press(screen.getAllByText('Edit expense')[0]);

    await waitFor(() => expect(screen.getByText(/follows a real booking/i)).toBeTruthy());
    await user.press(screen.getByText('Save'));

    await waitFor(() => expect(mockedApi.updateExpense).toHaveBeenCalled());
    const [, body] = mockedApi.updateExpense.mock.calls[0];
    // The three money fields must not be in the request at all — sending them is a 409.
    expect(body).not.toHaveProperty('actualPaise');
    expect(body).not.toHaveProperty('estimatedPaise');
    expect(body).not.toHaveProperty('paidPaise');
    expect(body.title).toBe('Sound Works');
  });

  it('offers to retry when the request failed', async () => {
    mockedApi.budget.mockRejectedValue(new Error('boom'));
    mockedApi.expenses.mockResolvedValue({ items: [], page: 1, hasMore: false });

    await renderBudget();

    await waitFor(() => expect(screen.getByText(RETRY)).toBeTruthy());
  });
});

const checklistOf = (over: Partial<Checklist> = {}): Checklist => ({
  items: [
    { id: 't1', title: 'Book the tent', category: 'tent', dueOn: '2027-03-01', priority: 'high', note: null, sortOrder: 0, done: false, overdue: true },
    { id: 't2', title: 'Confirm guests', category: null, dueOn: null, priority: 'normal', note: null, sortOrder: 1, done: true, overdue: false },
  ],
  total: 2, done: 1, pending: 1, overdue: 1, canSeedStarter: false,
  ...over,
});

const renderChecklist = () =>
  renderApp({ 'event/[id]/checklist': ChecklistScreen, index: Stub }, '/event/e1/checklist');

describe('checklist screen', () => {

  it('shows the progress and overdue count the server worked out', async () => {
    mockedApi.checklist.mockResolvedValue(checklistOf());

    await renderChecklist();

    await waitFor(() => expect(screen.getByText('1 of 2 done')).toBeTruthy());
    expect(screen.getByText('1 overdue')).toBeTruthy();
    expect(screen.getByText('Book the tent')).toBeTruthy();
  });

  it('offers the starting list only while there is nothing to lose', async () => {
    mockedApi.checklist.mockResolvedValue(checklistOf({ items: [], total: 0, done: 0, pending: 0, overdue: 0, canSeedStarter: true }));
    mockedApi.seedChecklist.mockResolvedValue({ added: 6 });

    await renderChecklist();
    const user = userEvent.setup();

    await waitFor(() => expect(screen.getByText('Use the starting list')).toBeTruthy());
    await user.press(screen.getByText('Use the starting list'));
    await waitFor(() => expect(mockedApi.seedChecklist).toHaveBeenCalledWith('e1'));
  });

  it('ticks a task straight away and tells the server afterwards', async () => {
    const after = checklistOf({
      items: checklistOf().items.map((x) => (x.id === 't1' ? { ...x, done: true, overdue: false } : x)),
      done: 2, pending: 0, overdue: 0,
    });
    mockedApi.checklist.mockResolvedValueOnce(checklistOf()).mockResolvedValue(after);
    mockedApi.updateTask.mockResolvedValue({ ...checklistOf().items[0], done: true });

    await renderChecklist();
    const user = userEvent.setup();

    await waitFor(() => expect(screen.getByText('1 of 2 done')).toBeTruthy());
    await user.press(screen.getAllByText('To do')[0]);

    // The count moves before the request settles — that is the point of the optimistic update.
    await waitFor(() => expect(screen.getByText('2 of 2 done')).toBeTruthy());
    expect(mockedApi.updateTask).toHaveBeenCalledWith('t1', { done: true });
  });

  it('rolls the tick back when the server refuses it', async () => {
    mockedApi.checklist.mockResolvedValue(checklistOf());
    mockedApi.updateTask.mockRejectedValue(new Error('nope'));

    await renderChecklist();
    const user = userEvent.setup();

    await waitFor(() => expect(screen.getByText('1 of 2 done')).toBeTruthy());
    await user.press(screen.getAllByText('To do')[0]);
    // Back to where it was, rather than leaving a tick the server never accepted.
    await waitFor(() => expect(screen.getByText('1 of 2 done')).toBeTruthy());
  });
});
