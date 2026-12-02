import brandMark from '../../assets/brand-mark.png';

export function WalletBrand() {
  return (
    <div className="wallet-pack__mark" aria-hidden="true">
      <span className="wallet-brand-icon"><img src={brandMark} alt="" /></span>
      <span>AGENTDASHBOARD</span>
    </div>
  );
}
