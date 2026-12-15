// Small celebration effects shared by the phones and the shared screen.
const FX = (() => {
  const COLORS = ['#e9b94a', '#d8433b', '#2e8b57', '#ffffff', '#5fa8d3', '#ff8fb8'];
  const quiet = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

  // A burst of confetti from a point on the screen (or the middle of an element).
  function burst(at, { count = 40, colors = COLORS, spread = 1 } = {}) {
    if (quiet()) return;
    let x = window.innerWidth / 2;
    let y = window.innerHeight / 2;
    if (at instanceof Element) {
      const r = at.getBoundingClientRect();
      x = r.left + r.width / 2;
      y = r.top + r.height / 2;
    } else if (at) ({ x, y } = at);
    const box = document.createElement('div');
    box.className = 'fx-burst';
    box.setAttribute('aria-hidden', 'true');
    for (let i = 0; i < count; i++) {
      const p = document.createElement('i');
      const angle = Math.random() * Math.PI * 2;
      const dist = (80 + Math.random() * 160) * spread;
      p.style.left = `${x}px`;
      p.style.top = `${y}px`;
      p.style.background = colors[i % colors.length];
      p.style.setProperty('--dx', `${Math.cos(angle) * dist}px`);
      p.style.setProperty('--dy', `${Math.sin(angle) * dist - 60}px`);
      p.style.setProperty('--spin', `${(Math.random() - 0.5) * 900}deg`);
      p.style.animationDelay = `${Math.random() * 0.08}s`;
      if (Math.random() < 0.35) p.style.borderRadius = '50%';
      box.append(p);
    }
    document.body.append(box);
    setTimeout(() => box.remove(), 1700);
  }

  // Restart a CSS animation class on an element.
  function replay(node, className) {
    if (!node) return;
    node.classList.remove(className);
    void node.offsetWidth;
    node.classList.add(className);
  }

  return { burst, replay };
})();
