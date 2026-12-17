// Paying in a browser. The app uses react-native-razorpay; a browser uses Razorpay's own
// checkout.js, which opens over the page. Either way the order is made by our server, the amount
// comes from the order and never from this file, and what the browser hands back is only ever sent
// to the server to be verified — a "success" here is not a paid booking until the server says so.
import type { PaymentOrder } from '@eventseva/app-shared';

const SCRIPT = 'https://checkout.razorpay.com/v1/checkout.js';

/** What Razorpay hands back; the server checks the signature over the other two. */
export interface RazorpayResult {
  razorpayOrderId: string;
  razorpayPaymentId: string;
  razorpaySignature: string;
}

export class PaymentCancelled extends Error {
  constructor() {
    super('cancelled');
  }
}

interface RazorpayHandlerResponse {
  razorpay_payment_id: string;
  razorpay_order_id: string;
  razorpay_signature: string;
}

interface RazorpayInstance {
  open(): void;
  on(event: 'payment.failed', handler: (e: { error?: { description?: string } }) => void): void;
}

type RazorpayConstructor = new (options: Record<string, unknown>) => RazorpayInstance;

declare global {
  interface Window {
    Razorpay?: RazorpayConstructor;
  }
}

let loading: Promise<RazorpayConstructor> | null = null;

/** Loads checkout.js once, however many times a page asks for it. */
function load(): Promise<RazorpayConstructor> {
  if (window.Razorpay) return Promise.resolve(window.Razorpay);
  loading ??= new Promise<RazorpayConstructor>((resolve, reject) => {
    const el = document.createElement('script');
    el.src = SCRIPT;
    el.async = true;
    el.onload = () => (window.Razorpay ? resolve(window.Razorpay) : reject(new Error('Razorpay did not load')));
    el.onerror = () => {
      loading = null;
      reject(new Error('Razorpay did not load'));
    };
    document.head.appendChild(el);
  });
  return loading;
}

export interface PayOptions {
  order: PaymentOrder;
  /** Shown in the Razorpay window, so the customer knows what they are paying for. */
  description: string;
  prefill?: { name?: string | null; contact?: string };
}

/**
 * Opens the checkout and resolves with what Razorpay returned. Rejects with `PaymentCancelled` when
 * the customer closes the window, which is not an error worth showing as one.
 */
export async function payWithRazorpay({ order, description, prefill }: PayOptions): Promise<RazorpayResult> {
  const Razorpay = await load();
  return new Promise<RazorpayResult>((resolve, reject) => {
    let done = false;
    const checkout = new Razorpay({
      key: order.keyId,
      amount: order.amountPaise,
      currency: order.currency,
      order_id: order.orderId,
      name: 'EventSeva',
      description,
      prefill: { name: prefill?.name ?? undefined, contact: prefill?.contact },
      theme: { color: '#263baa' },
      handler: (res: RazorpayHandlerResponse) => {
        done = true;
        resolve({ razorpayOrderId: res.razorpay_order_id, razorpayPaymentId: res.razorpay_payment_id, razorpaySignature: res.razorpay_signature });
      },
      modal: {
        ondismiss: () => {
          // Closing the window is not a failure. The order stays open: paying again reuses it.
          if (!done) reject(new PaymentCancelled());
        },
      },
    });
    checkout.on('payment.failed', (e) => {
      done = true;
      reject(new Error(e.error?.description ?? 'Payment failed'));
    });
    checkout.open();
  });
}
