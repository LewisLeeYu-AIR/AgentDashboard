import { describe, expect, it } from 'vitest';
import { computeWalletLayout } from './wallet-layout';

describe('computeWalletLayout', () => {
  it.each([
    [0, 0, 2, 0, 160, 1050], [1, 1, 2, 0, 160, 1050], [2, 2, 3, 0, 160, 1210],
    [3, 3, 4, 0, 160, 1370], [4, 4, 5, 0, 160, 1530], [5, 5, 6, 0, 132, 1550],
    [6, 6, 7, 0, 110, 1550], [7, 7, 8, 0, 94, 1548], [8, 6, 8, 2, 94, 1548],
  ])('fits %i agents in the deck and respects the animation budget', (
    agents, agentSlots, faceCount, moreCount, stagger, introDuration,
  ) => {
    const layout = computeWalletLayout(agents, 580);
    expect(layout).toMatchObject({ agentSlots, faceCount, moreCount, stagger, introDuration });
    expect(layout.packTop).toBe(faceCount * layout.pitch);
    expect(layout.cardHeight).toBe(layout.packTop + 120);
    expect(layout.quickDuration).toBe(260 + (faceCount - 1) * 20);
  });

  it('bounds pitch and the pocket height using the available stage', () => {
    expect(computeWalletLayout(7, 0)).toMatchObject({ pitch: 44, packHeight: 220, density: 'compact' });
    expect(computeWalletLayout(1, 4000)).toMatchObject({ pitch: 78, packHeight: 420, density: 'comfortable' });
    expect(computeWalletLayout(7, 580)).toMatchObject({ pitch: 44, packTop: 352, packHeight: 228 });
    expect(computeWalletLayout(7, 760).pitch).toBeCloseTo(53.2);
  });

  it.each([560, 775, 960])('fills a native window of height %i with a shorter pocket', (height) => {
    const layout = computeWalletLayout(6, height, true);
    expect(layout.headerHeight - 8).toBeGreaterThanOrEqual(80);
    expect(layout.packTop).toBeCloseTo(layout.headerHeight + (layout.faceCount - 1) * layout.pitch);
    expect(layout.pitch).toBeGreaterThanOrEqual(44);
    expect(layout.packHeight).toBeCloseTo(height * 0.30);
    expect(layout.packTop + layout.packHeight).toBe(height);
  });
});
