// Item 21: PricingPage — renders the catalog, upgrade via Checkout,
// paid-plan changes and Free downgrade via the customer portal.
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import PricingPage from '../PricingPage';

const mockNavigate = vi.fn();
const mockUseAuth = vi.fn();
const mockCreateCheckoutSession = vi.fn();
const mockCreatePortalSession = vi.fn();

vi.mock('react-router-dom', async () => {
  const actual = await vi.importActual<typeof import('react-router-dom')>('react-router-dom');
  return { ...actual, useNavigate: () => mockNavigate };
});

vi.mock('../../contexts/AuthContext', () => ({
  useAuth: () => mockUseAuth(),
}));

vi.mock('../../services/apiClient', () => ({
  buildApiUrl: (path: string) => path,
}));

const TEST_PLANS = [
  {
    id: 'free',
    name: 'Free',
    description: 'Try ChatScream',
    price: 0,
    interval: 'month',
    features: ['Basic studio', 'Local recording'],
    limits: { destinations: 1, cloudStreamHours: 0, storage: 1 },
    stripePriceId: 'price_free',
    hasWatermark: true,
    purchasable: true,
    legacy: false,
    flags: {},
  },
  {
    id: 'creator',
    name: 'Creator',
    description: 'For working creators',
    price: 20,
    interval: 'month',
    features: ['Multistreaming', 'Custom branding'],
    limits: { destinations: 3, cloudStreamHours: 0, storage: 25 },
    stripePriceId: 'price_test_creator',
    hasWatermark: false,
    purchasable: true,
    legacy: false,
    flags: {},
  },
  {
    id: 'professional',
    name: 'Professional',
    description: 'Remote cameras and rundowns',
    price: 80,
    interval: 'month',
    features: ['Remote cameras', 'Production rundowns'],
    limits: { destinations: 5, cloudStreamHours: 8, storage: 100 },
    stripePriceId: 'price_test_professional',
    popular: true,
    hasWatermark: false,
    purchasable: true,
    legacy: false,
    flags: {},
  },
  {
    id: 'enterprise-studio',
    name: 'Enterprise',
    description: 'Cloud broadcast for teams',
    price: 59.99,
    interval: 'month',
    features: ['Team directing', 'Scheduled channels'],
    limits: { destinations: 8, cloudStreamHours: 20, storage: 250 },
    stripePriceId: 'price_test_broadcast',
    contactOnly: true,
    hasWatermark: false,
    purchasable: true,
    legacy: false,
    flags: {},
  },
];

vi.mock('../../services/stripe', () => ({
  createCheckoutSession: (...args: unknown[]) => mockCreateCheckoutSession(...args),
  createPortalSession: (...args: unknown[]) => mockCreatePortalSession(...args),
  formatPrice: (price: number) => `$${price.toFixed(2).replace(/\.00$/, '')}`,
  getPublicPlans: () => TEST_PLANS,
  isPlanCheckoutReady: (plan: { stripePriceId: string }) =>
    !plan.stripePriceId.startsWith('price_placeholder_'),
}));

const fetchMock = vi.fn();

const authState = (plan: string | null) => ({
  user: plan === null ? null : { email: 'creator@example.com', uid: 'user-1' },
  userProfile:
    plan === null
      ? null
      : {
          uid: 'user-1',
          email: 'creator@example.com',
          subscription: { plan },
        },
  logout: vi.fn(),
  loading: false,
  error: null,
  configError: null,
  clearError: vi.fn(),
  sessionToken: plan === null ? null : 'tok-user-1',
  refreshProfile: vi.fn(),
  refreshSession: vi.fn(),
  isAuthenticated: plan !== null,
});

const renderPage = () =>
  render(
    <MemoryRouter>
      <PricingPage />
    </MemoryRouter>,
  );

describe('PricingPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    Object.defineProperty(window, 'location', {
      value: { href: 'http://localhost:3000/pricing', origin: 'http://localhost:3000' },
      writable: true,
      configurable: true,
    });
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({
        plans: TEST_PLANS.map((p) => ({ id: p.id, stripePriceId: p.stripePriceId, checkoutReady: true, priceCents: Math.round(p.price * 100) })),
      }),
    });
    vi.stubGlobal('fetch', fetchMock);
    mockCreateCheckoutSession.mockResolvedValue('https://checkout.stripe.test/s-1');
    mockCreatePortalSession.mockResolvedValue('https://billing.stripe.test/portal-1');
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('renders the included tiers and their monthly prices', () => {
    mockUseAuth.mockReturnValue(authState(null));
    renderPage();
    for (const name of ['Free', 'Creator', 'Professional', 'Enterprise']) {
      expect(screen.getByRole('heading', { name })).toBeInTheDocument();
    }
    expect(screen.getByText('$20')).toBeInTheDocument();
    expect(screen.getByText('$80')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Contact us' })).toHaveAttribute('href', '/contact');
    expect(screen.getByText('Multistreaming')).toBeInTheDocument();
    expect(screen.getByText('Team directing')).toBeInTheDocument();
  });

  it('sends a signed-out visitor to signup when choosing a plan', async () => {
    mockUseAuth.mockReturnValue(authState(null));
    renderPage();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Choose Creator' })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: 'Choose Creator' }));
    expect(mockNavigate).toHaveBeenCalledWith('/signup?plan=creator');
    expect(mockCreateCheckoutSession).not.toHaveBeenCalled();
  });

  it('upgrades a Free user through Checkout with the catalog price id', async () => {
    mockUseAuth.mockReturnValue(authState('free'));
    renderPage();
    expect(screen.getByRole('button', { name: 'Current plan' })).toBeDisabled();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Upgrade to Creator' })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: 'Upgrade to Creator' }));
    await waitFor(() =>
      expect(mockCreateCheckoutSession).toHaveBeenCalledWith(
        'price_test_creator',
        'user-1',
        'creator@example.com',
        'http://localhost:3000/dashboard?checkout=success',
        'http://localhost:3000/pricing',
        undefined,
        'tok-user-1',
      ),
    );
    expect(window.location.href).toBe('https://checkout.stripe.test/s-1');
  });

  it('routes a paid-plan change through the customer portal, not a second Checkout', async () => {
    mockUseAuth.mockReturnValue(authState('professional'));
    renderPage();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Switch to Creator' })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: 'Switch to Creator' }));
    await waitFor(() =>
      expect(mockCreatePortalSession).toHaveBeenCalledWith(
        '',
        'http://localhost:3000/pricing',
        'tok-user-1',
      ),
    );
    expect(mockCreateCheckoutSession).not.toHaveBeenCalled();
    expect(window.location.href).toBe('https://billing.stripe.test/portal-1');
  });

  it('disables checkout and shows the note when a tier price is not configured', async () => {
    mockUseAuth.mockReturnValue(authState('free'));
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({
        plans: TEST_PLANS.map((p) => ({
          id: p.id,
          checkoutReady: true,
          priceCents: p.id === 'creator' ? 999 : Math.round(p.price * 100),
          stripePriceId: p.id === 'enterprise-studio' ? null : p.stripePriceId,
        })),
      }),
    });
    renderPage();
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Upgrade to Creator' })).toBeDisabled(),
    );
    expect(screen.getByText('Checkout coming soon.')).toBeInTheDocument();
  });
});
