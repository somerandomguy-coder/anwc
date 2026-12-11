import { createRoot } from 'react-dom/client';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import './styles.css';

/**
 * Seeded cases for the explain, sweep and align tools. Each case has a broken variant with one
 * planted defect and a healthy control that differs only in that defect.
 */
const caseIds = ['stacking-trap', 'band-clip', 'near-miss', 'blame', 'capacity', 'sticky', 'text-scale'] as const;
type CaseId = typeof caseIds[number];

function StackingTrap({ broken, onPay }: { broken: boolean; onPay: () => void }) {
  return <div className={`checkout-row ${broken ? 'trap' : ''}`}>
    <section className="summary-card" aria-label="Order summary">
      <h2>Order summary</h2>
      <p>2 items, ready to ship.</p>
      <button data-anwc-key="pay-now" data-anwc-expect="interactive" onClick={onPay}>Pay now</button>
    </section>
    <aside className="promo-banner">Spring offer: free returns</aside>
  </div>;
}

function BandClip({ broken, onPick }: { broken: boolean; onPick: (plan: string) => void }) {
  const tiers = ['Solo', 'Team', 'Company'];
  return <section className={`tiers ${broken ? 'band' : ''}`} aria-label="Plans">
    {tiers.map((tier) => <article className="tier" key={tier}>
      <h2>{tier}</h2>
      <p>Everything in the plan, billed once a year.</p>
      <button data-anwc-key={`${tier.toLowerCase()}-annual`} data-anwc-expect={tier === 'Team' ? 'interactive' : undefined} onClick={() => onPick(tier)}>Start the annual {tier} plan</button>
    </article>)}
  </section>;
}

function BlameCard({ broken, onPick }: { broken: boolean; onPick: () => void }) {
  return <article className={`blame-card ${broken ? 'blame-broken' : ''}`}>
    <h2>Pro</h2>
    <p>One price, annual billing.</p>
    <button data-anwc-key="pro-annual" data-anwc-expect="interactive" className={broken ? 'nowrap-util' : ''} onClick={onPick}>Start the annual Pro plan</button>
  </article>;
}

function buildLabel(words: string[], len: number): string {
  if (len <= 0) return '';
  let text = '';
  let index = 0;
  while (text.length < len) {
    if (text.length > 0) text += ' ';
    text += words[index % words.length]!;
    index += 1;
  }
  return text.slice(0, len);
}

function NonMonoHeadline({ length }: { length: number }) {
  const ref = useRef<HTMLHeadingElement>(null);
  const words = 'Wrap then fit again here'.split(' ');
  useLayoutEffect(() => {
    if (ref.current) ref.current.textContent = buildLabel(words, length);
  }, [length]);
  return <h3 className="capacity-nonmono" data-anwc-key="capacity-nonmono" ref={ref} />;
}

function CapacityCase({ broken, len, items, chips, nonmono }: { broken: boolean; len: number; items: number; chips: number; nonmono: number }) {
  const words = 'Start the annual Team plan'.split(' ');
  const pool = ['Projects', 'Reports', 'Approvals', 'Audit log', 'SSO', 'Priority support'];
  const chipPool = ['Alpha', 'Beta', 'Gamma', 'Delta', 'Epsilon', 'Zeta', 'Eta', 'Theta'];
  const features = Array.from({ length: items }, (_, index) => pool[index % pool.length]!);
  const chipItems = Array.from({ length: chips }, (_, index) => chipPool[index % chipPool.length]!);
  return <section className={`capacity-card ${broken ? 'tight' : ''}`} aria-label="Capacity">
    <h2 data-anwc-key="plan-name">Team</h2>
    <p className="capacity-price">$24</p>
    <NonMonoHeadline length={nonmono} />
    <div className="cta-wrap">
      <button data-anwc-key="capacity-cta" data-anwc-expect="interactive">{buildLabel(words, len)}</button>
    </div>
    <ul className="capacity-features" aria-label="Features">
      {features.map((name, index) => (
        <li key={`${index}-${name}`} data-anwc-key={index === features.length - 1 ? 'capacity-feature' : undefined}>{name}</li>
      ))}
    </ul>
    <ul className="capacity-chips" aria-label="Tags">
      {chipItems.map((name, index) => (
        <li key={`${index}-${name}`} data-anwc-key={index === chipItems.length - 1 ? 'capacity-chip' : undefined}>{name}</li>
      ))}
    </ul>
  </section>;
}

function StickyScroll({ broken }: { broken: boolean }) {
  const blocks = Array.from({ length: 24 }, (_, index) => `Section ${index + 1}: confirm the billing address and delivery window.`);
  return <article className={`sticky-form ${broken ? 'broken' : 'healthy'}`}>
    <header className="sticky-bar" data-anwc-key="sticky-header"><h2>Checkout</h2></header>
    <div className="sticky-body">
      {blocks.map((text) => <p key={text}>{text}</p>)}
      <button type="button" data-anwc-key="save-form" data-anwc-expect="interactive">Save</button>
    </div>
  </article>;
}

function TextScaleNav({ broken }: { broken: boolean }) {
  const links = ['Home', 'Products', 'Pricing', 'Docs', 'Support', 'Sign in'];
  return <nav className={`top-nav ${broken ? 'tight' : ''}`} aria-label="Primary" data-anwc-key="primary-nav">
    {links.map((label) => <a key={label} data-anwc-key={`nav-${label.toLowerCase().replace(/\s+/g, '-')}`} href={`#${label.toLowerCase().replace(/\s+/g, '-')}`}>{label}</a>)}
  </nav>;
}

function NearMiss({ broken, allowPrice }: { broken: boolean; allowPrice: boolean }) {
  return <div className={broken ? 'near' : ''}>
    <h2 className="hero-title" data-anwc-key="hero-title">Plans for every team</h2>
    <section className="card" aria-label="Featured plan">
      <h3 data-anwc-key="card-title">Team</h3>
      <p className="price" data-anwc-key="card-price" data-anwc-allow={allowPrice ? 'alignment' : undefined}>$24 per seat</p>
      <p data-anwc-key="card-copy">Shared projects, reports and approvals.</p>
      <ul className="features">
        <li>Projects</li>
        <li>Reports</li>
        <li>Approvals</li>
        <li data-anwc-key="last-feature">Audit log</li>
      </ul>
    </section>
  </div>;
}

function App() {
  const search = new URLSearchParams(location.search);
  const caseId = (caseIds.find((value) => value === search.get('case')) ?? 'stacking-trap') as CaseId;
  const broken = search.get('variant') !== 'healthy';
  const [status, setStatus] = useState('Nothing chosen yet');
  const rootFont = search.get('rootFont');
  const scrollY = search.get('scrollY');
  useEffect(() => {
    document.documentElement.classList.toggle('sticky-scroll-pad', caseId === 'sticky' && !broken);
    return () => document.documentElement.classList.remove('sticky-scroll-pad');
  }, [caseId, broken]);
  useLayoutEffect(() => {
    if (scrollY === null) return;
    const y = Number(scrollY);
    if (Number.isFinite(y) && y >= 0) window.scrollTo(0, y);
  }, [scrollY]);
  useEffect(() => {
    let tag = document.getElementById('tools-lab-root-font');
    if (!rootFont) {
      tag?.remove();
      return;
    }
    if (!tag) {
      tag = document.createElement('style');
      tag.id = 'tools-lab-root-font';
      document.head.appendChild(tag);
    }
    tag.textContent = `html { font-size: ${rootFont}% !important; }`;
    return () => tag?.remove();
  }, [rootFont]);
  const capacityOnly = caseId === 'capacity';
  return <main className="lab" data-anwc-scenario={`tools-${caseId}-${broken ? 'broken' : 'healthy'}`}>
    {!capacityOnly && <>
      <h1>ANWC tools lab</h1>
      <nav aria-label="Cases">{caseIds.map((id) => <a key={id} href={`/?case=${id}&variant=${broken ? 'broken' : 'healthy'}`}>{id}</a>)}<a href={`/?case=${caseId}&variant=${broken ? 'healthy' : 'broken'}`}>View {broken ? 'healthy' : 'broken'}</a></nav>
    </>}
    {caseId === 'stacking-trap' && <StackingTrap broken={broken} onPay={() => setStatus('Payment started')} />}
    {caseId === 'band-clip' && <BandClip broken={broken} onPick={(plan) => setStatus(`${plan} plan chosen`)} />}
    {caseId === 'near-miss' && <NearMiss broken={broken} allowPrice={search.get('allow') === 'price'} />}
    {caseId === 'blame' && <BlameCard broken={broken} onPick={() => setStatus('Pro plan chosen')} />}
    {caseId === 'capacity' && <CapacityCase
      broken={broken}
      len={Math.max(1, Number(search.get('len') ?? '30') || 30)}
      items={Math.max(1, Number(search.get('items') ?? '2') || 2)}
      chips={Math.max(1, Number(search.get('chips') ?? '2') || 2)}
      nonmono={Math.max(1, Number(search.get('nonmono') ?? '12') || 12)}
    />}
    {caseId === 'sticky' && <StickyScroll broken={broken} />}
    {caseId === 'text-scale' && <TextScaleNav broken={broken} />}
    <p id="status" role="status">{status}</p>
  </main>;
}

createRoot(document.getElementById('root')!).render(<App />);
