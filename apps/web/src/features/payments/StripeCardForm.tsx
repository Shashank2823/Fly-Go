import { Elements, PaymentElement, useElements, useStripe } from '@stripe/react-stripe-js';
import { loadStripe, type Stripe } from '@stripe/stripe-js';
import { Lock } from 'lucide-react';
import { type FormEvent, useState } from 'react';
import { Alert } from '../../components/ui/Alert';
import { Button } from '../../components/ui/Button';
import { Spinner } from '../../components/ui/Skeleton';
import type { Money } from '../../lib/format';
import { formatMoney } from '../../lib/format';

// One Stripe.js instance per publishable key (loading it twice warns and wastes a request).
const stripes = new Map<string, Promise<Stripe | null>>();
const stripeFor = (key: string) => {
  if (!stripes.has(key)) stripes.set(key, loadStripe(key));
  return stripes.get(key)!;
};

interface Props {
  clientSecret: string;
  publishableKey: string;
  amount: Money;
  /** Where Stripe sends the traveller back after a redirect-based step (e.g. 3-D Secure). */
  returnUrl: string;
  /** Stripe accepted the payment; FlyGo now waits for the webhook to confirm the booking. */
  onSubmitted: () => void;
}

function CardForm({
  amount,
  returnUrl,
  onSubmitted,
}: Omit<Props, 'clientSecret' | 'publishableKey'>) {
  const stripe = useStripe();
  const elements = useElements();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!stripe || !elements || busy) return;
    setBusy(true);
    setMessage(null);
    const { error } = await stripe.confirmPayment({
      elements,
      confirmParams: { return_url: returnUrl },
      redirect: 'if_required',
    });
    // Accepted, or declined by the bank: either way Stripe's webhook now reports the outcome,
    // and a decline makes the checkout page start a fresh payment for the retry (this intent is
    // never reused, so a late success can't sneak in).
    if (!error || error.type === 'card_error') return onSubmitted();
    // Incomplete or invalid details: fix them and resubmit here.
    setBusy(false);
    setMessage(error.message ?? 'The payment could not be completed.');
  };

  return (
    <form onSubmit={(e) => void submit(e)} className="space-y-4">
      <PaymentElement options={{ layout: 'tabs' }} />
      {message && <Alert>{message}</Alert>}
      <Button type="submit" size="lg" className="w-full" disabled={!stripe || busy}>
        {busy ? (
          <Spinner className="border-white/30 border-t-white" label="Confirming payment" />
        ) : (
          <Lock className="size-4" aria-hidden />
        )}
        {busy ? 'Confirming…' : `Pay ${formatMoney(amount)}`}
      </Button>
    </form>
  );
}

/** Stripe's Payment Element: card details go straight from the browser to Stripe, never to FlyGo. */
export default function StripeCardForm({ clientSecret, publishableKey, ...rest }: Props) {
  return (
    <Elements
      stripe={stripeFor(publishableKey)}
      options={{
        clientSecret,
        appearance: {
          theme: 'stripe',
          variables: {
            colorPrimary: '#0a1f44',
            borderRadius: '12px',
            fontFamily: 'Plus Jakarta Sans, system-ui, sans-serif',
          },
        },
      }}
    >
      <CardForm {...rest} />
    </Elements>
  );
}
