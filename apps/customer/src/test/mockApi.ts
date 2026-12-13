// jest.mock factory for src/lib/api: every route is a jest.fn() the test sets up.
export function mockApiModule() {
  const names = [
    'sendOtp', 'verifyOtp', 'logout', 'logoutAll', 'me', 'updateMe', 'deleteAccount', 'categories', 'vendors', 'vendor', 'reviews', 'availability',
    'events', 'event', 'createEvent', 'bookings', 'booking', 'createBooking', 'startPayment', 'verifyPayment', 'devPay',
    'cancelBooking', 'review', 'shortlist', 'save', 'unsave', 'startChat', 'conversations', 'messages', 'sendMessage',
    'complaints', 'createComplaint', 'notifications', 'markNotificationsRead', 'offers', 'applyCoupon', 'removeCoupon',
    'rentals', 'quote', 'requestRental', 'rental', 'answerCharge', 'vendorTravel', 'updateEvent',
    'engineServices', 'bundles', 'engineQuote', 'requestEngine', 'checkoutQuote', 'checkout', 'licence', 'saveLicence', 'signLicencePhoto', 'signAnswerUpload', 'answerFile', 'trip', 'ackInspection',
    'changes', 'requestChange', 'cancelChange', 'invoice', 'cash', 'handoverCode',
    'cancelPreview', 'money', 'serviceDay', 'checkoutView', 'checkoutPay', 'checkoutPayVerify', 'checkoutDevPay',
    // planning (Phase A)
    'budget', 'addBudgetCategory', 'updateBudgetCategory', 'deleteBudgetCategory',
    'expenses', 'addExpense', 'updateExpense', 'deleteExpense',
    'checklist', 'seedChecklist', 'addTask', 'updateTask', 'deleteTask',
    // discovery (Phase B)
    'compareVendors', 'inspirationCategories', 'inspiration', 'inspirationItem',
    'savedInspiration', 'saveInspiration', 'unsaveInspiration',
    // delivery & pickup (Phase D)
    'deliveries',
    // damage & loss (Phase E)
    'damageReports', 'answerDamageReport',
  ];
  return {
    api: Object.fromEntries(names.map((n) => [n, jest.fn(() => new Promise(() => undefined))])),
    client: {},
    onSessionEnded: jest.fn(),
  };
}
