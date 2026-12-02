export const WALLET_AGENT_LIMIT = 7;
export const WALLET_AGENTS_WITH_MORE = 6;

export function computeWalletLayout(agentCount: number, stageHeight: number, fillWindow = false) {
  const hasMore = agentCount > WALLET_AGENT_LIMIT;
  const agentSlots = hasMore ? WALLET_AGENTS_WITH_MORE : agentCount;
  const moreCount = hasMore ? agentCount - agentSlots : 0;
  // An empty snapshot still has a settings placeholder and the overview card.
  const faceCount = Math.max(agentSlots, 1) + 1 + Number(hasMore);
  const stackShare = fillWindow ? 0.70 : 0.56;
  const maxPitch = fillWindow ? 96 : 78;
  const rowHeight = Math.min(maxPitch, Math.max(44, stackShare * stageHeight / faceCount));
  // Clear the 80px native caption overlay even when the first card lifts by 8px.
  const headerHeight = fillWindow ? Math.max(88, rowHeight) : rowHeight;
  const pitch = Math.max(44, rowHeight - (headerHeight - rowHeight) / (faceCount - 1));
  const packTop = faceCount * pitch + (headerHeight - pitch);
  const remainingHeight = stageHeight - packTop;
  const packHeight = fillWindow ? Math.max(96, remainingHeight) : Math.min(420, Math.max(220, remainingHeight));
  const stagger = Math.floor(Math.min(160, Math.max(80, 660 / Math.max(faceCount - 1, 1))));
  return {
    agentSlots, moreCount, faceCount, headerHeight, pitch, packTop, cardHeight: packTop + 120,
    packHeight,
    stagger, introDuration: 650 + (faceCount - 1) * stagger + 240,
    quickDuration: 80 + (faceCount - 1) * 20 + 180,
    density: pitch < 56 ? 'compact' : 'comfortable',
  };
}
