// Original local fixtures. Each run starts with a fresh instance.
// Implementations receive actions, never a requirement or its expected values.
export function tideChart(version) {
  const inset = 9;
  const offsets = { original: 38, fixed: 25, regression: 25 };
  const gutter = version === 'regression' ? 12 : 11;
  return {
    callout: { x: 22, y: inset + offsets[version], width: 160 - 2 * gutter, height: 28 },
    legend: { visible: true, label: 'Meters' },
  };
}

export const attempts = [
  { actionId: 'reserve', input: { locker: 'L-17', slots: 2 } },
  { actionId: 'reserve', input: { locker: 'L-17', slots: 2 } },
];

export function lockers(version) {
  let remaining = 6;
  const held = new Set();
  return (actionId, { locker, slots }) => {
    if (actionId !== 'reserve' || !Number.isSafeInteger(slots) || slots < 1) {
      throw new Error('Invalid reservation');
    }
    const duplicate = held.has(locker);
    if (!duplicate || version === 'regression') remaining -= slots;
    held.add(locker);
    const status = duplicate ? (version === 'original' ? 500 : 409) : 201;
    return { receipt: { status, remaining }, inventory: { reservations: held.size } };
  };
}
