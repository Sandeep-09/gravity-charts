// Small order-flow indicators that live with the web app (same interface as web/src/indicators/).
const nanArr = n => new Float64Array(n).fill(NaN);

export const OF_INDICATORS = {
  bsratio: {
    id: 'bsratio', title: 'Buy/Sell Volume Ratio', group: 'Order Flow', position: 'pane', needs: ['bars'],
    description: 'Share of each bar\'s volume traded by buy aggressors, from bv / (bv + sv). Above 50% means buyers lifted the offer more.',
    titleInputs: ['smooth'],
    inputs: [{ name: 'smooth', label: 'Smoothing (bars)', type: 'number', default: 1, min: 1, max: 50, step: 1 }],
    compute({ bars, inputs }) {
      const n = bars.length, v = nanArr(n), colors = new Array(n), sm = nanArr(n);
      const k = Math.max(1, Math.round(inputs.smooth || 1));
      let acc = 0, cnt = 0; const q = [];
      for (let i = 0; i < n; i++) {
        const b = bars[i], t = b.bv + b.sv;
        v[i] = t > 0 ? b.bv / t * 100 : NaN;
        colors[i] = v[i] >= 50 ? 'rgba(217,119,87,0.85)' : 'rgba(206,206,206,0.7)';
        if (isFinite(v[i])) { q.push(v[i]); acc += v[i]; cnt++; if (q.length > k) { acc -= q.shift(); cnt--; } sm[i] = acc / cnt; }
      }
      const base = new Float64Array(n).fill(50);
      return {
        plots: [
          { id: 'base', title: 'Mid', type: 'line', values: base, visible: false },
          { id: 'ratio', title: 'Buy %', type: 'histogram', color: '#d97757', values: v, colors, priceLabel: false },
          ...(k > 1 ? [{ id: 'sm', title: 'Smoothed', type: 'line', color: '#e8e6e3', width: 1.5, values: sm }] : []),
        ],
        levels: [{ value: 50, color: 'rgba(152,154,164,0.45)', dash: true }, { value: 70, color: 'rgba(217,119,87,0.3)', style: 'dotted' }, { value: 30, color: 'rgba(206,206,206,0.3)', style: 'dotted' }],
      };
    },
  },
  largeprints: {
    id: 'largeprints', title: 'Large Prints (tape filter)', group: 'Order Flow', position: 'overlay', needs: ['bars', 'trades'],
    description: 'Single prints from the live tape at or above a size, drawn at their time and price. Covers the recent tape held in the browser.',
    titleInputs: ['min'],
    inputs: [{ name: 'min', label: 'Min print size', type: 'number', default: 20, min: 1, max: 5000, step: 1 }],
    compute({ bars, inputs, trades }) {
      const shapes = [];
      if (!bars.length || !trades || !trades.length) return { plots: [], shapes };
      const tf = bars.length > 1 ? bars[bars.length - 1].t - bars[bars.length - 2].t : 60000;
      let j = 0;
      for (const tr of trades) {
        const [ts, price, size, side] = tr;
        if (size < inputs.min) continue;
        while (j + 1 < bars.length && bars[j + 1].t <= ts) j++;
        if (ts < bars[0].t || ts > bars[bars.length - 1].t + tf) continue;
        shapes.push({ kind: 'square', i: j, t: ts, atTime: true, price, size: Math.min(26, 6 + Math.sqrt(size) * 1.6), color: side > 0 ? 'rgba(217,119,87,0.45)' : 'rgba(206,206,206,0.4)', stroke: side > 0 ? '#d97757' : '#cecece', text: String(size), tooltip: `${side > 0 ? 'Buy' : 'Sell'} print ${size} @ ${price}` });
      }
      return { plots: [], shapes };
    },
  },
};
