const BANKS: Array<[bank: string, currency: string, feeCapMinor: number, highValueMinor: number]> = [
  ['Hudson Trust, New York', 'USD', 5000, 10_000_000], ['Rhein Handelsbank, Frankfurt', 'EUR', 5000, 10_000_000],
  ['Thames & Lombard, London', 'GBP', 4000, 8_000_000], ['Sakura Clearing, Tokyo', 'JPY', 5000, 15_000_000],
  ['Helvetia Privat, Zurich', 'CHF', 5000, 10_000_000], ['Konkan National, Mumbai', 'INR', 250000, 800_000_000],
  ['Merlion Bank, Singapore', 'SGD', 5000, 13_000_000], ['Gulf Settlement, Kuwait', 'KWD', 15000, 30_000_000],
];

/** Made-up banks. Account N is always the same, so generated files and the database agree. */
export function seedAccount(n: number) {
  const [bank, currency, feeCap, highValue] = BANKS[n % BANKS.length]!;
  return { code: `NOSTRO-${currency}-${String(n + 1).padStart(4, '0')}`, bank, currency, feeCap, highValue };
}
