import { createRoot } from 'react-dom/client';
import './case.css';

function App() {
  const search = new URLSearchParams(location.search);
  const grid = search.get('grid') === '1';
  const pairs = search.get('pairs') === '1';
  const button = (
    <button type="button" data-anwc-key="cta" data-anwc-expect="interactive" className="cta">
      Start the annual Pro plan today
    </button>
  );
  return (
    <article className={`shell${grid ? ' grid' : ''}`}>
      {pairs ? <div className="mid">{button}</div> : button}
    </article>
  );
}

createRoot(document.getElementById('root')!).render(<App />);