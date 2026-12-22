import { registerClockOffset, serverTimeOf } from './sync.service';

describe('register clocks', () => {
  const at = (time: string) => new Date(`2026-01-05T${time}Z`);

  it('places a sale correctly when the register clock is wrong', () => {
    // The register is 10 minutes slow and uploads an hour after the sale.
    const offset = registerClockOffset(at('08:50:00'), at('09:00:00'));
    expect(serverTimeOf(at('07:50:00'), offset)).toEqual(at('08:00:00'));
  });

  it('is unknown for registers that do not send their time', () => {
    const offset = registerClockOffset(undefined, at('09:00:00'));
    expect(serverTimeOf(at('08:00:00'), offset)).toBeNull();
    expect(serverTimeOf(undefined, 0)).toBeNull();
  });

  it('never places a sale in the future', () => {
    const later = new Date(Date.now() + 3_600_000);
    expect(+serverTimeOf(later, 0)!).toBeLessThanOrEqual(Date.now());
  });
});
