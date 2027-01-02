import { preparePromo, promoEndsAt, promoIsOver } from './promo';

describe('promo products', () => {
  const zone = process.env.APP_TIMEZONE;
  beforeAll(() => {
    process.env.APP_TIMEZONE = 'Asia/Manila';
  });
  afterAll(() => {
    if (zone === undefined) delete process.env.APP_TIMEZONE;
    else process.env.APP_TIMEZONE = zone;
  });

  it('is still sold for the whole last day of the store', () => {
    const lastMoment = new Date('2027-01-15T15:59:59.999Z');
    expect(promoEndsAt('2027-01-15')).toBe(lastMoment.toISOString());
    expect(promoIsOver('2027-01-15', lastMoment)).toBe(false);
    expect(promoIsOver('2027-01-15', new Date(+lastMoment + 1))).toBe(true);
  });

  it('has no end without a last day', () => {
    expect(promoEndsAt(null)).toBeUndefined();
    expect(promoIsOver(null)).toBe(false);
    expect(promoIsOver(undefined)).toBe(false);
  });

  const product = (extra: object) => ({
    isPromo: true,
    promoEndsOn: null as string | null,
    infiniteStock: false,
    ...extra,
  });

  it('only keeps a last day on a promo', () => {
    const regular = product({ isPromo: false, promoEndsOn: '2999-01-01' });
    preparePromo(regular);
    expect(regular.promoEndsOn).toBeNull();
  });

  it('refuses a new last day in the past, but not the one it already had', () => {
    const ended = product({ promoEndsOn: '2020-01-01' });
    expect(() => preparePromo(ended)).toThrow(/in the past/);
    expect(() => preparePromo(ended, '2020-01-02')).toThrow(/in the past/);
    expect(() => preparePromo(ended, '2020-01-01')).not.toThrow();
  });

  it('needs a last day when the stock is unlimited', () => {
    expect(() => preparePromo(product({ infiniteStock: true }))).toThrow(
      /needs a last day/,
    );
    expect(() =>
      preparePromo(product({ infiniteStock: true, promoEndsOn: '2999-01-01' })),
    ).not.toThrow();
  });
});
