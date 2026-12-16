function isLightMode(){return document.documentElement.classList.contains("light-polarity");}
    const tickerNodes = new Map();

    function formatTickerPrice(price) {
      return '$' + price.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    }

    function formatTickerChange(change) {
      return (change >= 0 ? '+' : '') + change.toFixed(2) + '%';
    }

    function initHoldingsMarquee() {
      const track = document.getElementById('macro-marquee-track');
      if (!track) return;
      if (!holdingsLoaded) {
        track.innerHTML = '<span class="inline-flex items-center gap-2 px-6 text-mut">Loading stocks…</span>';
        return;
      }
      if (!equities.length) {
        // Nothing recommended yet today: say so, instead of an empty bar.
        track.innerHTML = '<span class="inline-flex items-center gap-2 px-6 text-mut">No stocks held or queued yet today · recommendations appear after each trading run</span>';
        return;
      }
      const segment = equities.map((eq, index) => `
        <span class="inline-flex items-center gap-2 px-6 border-r border-hair">
          <span class="text-mut">${eq.ticker} · ${eq.statusLabel === 'BUY PENDING' ? 'QUEUED' : eq.statusLabel || eq.sector}</span>
          <strong class="text-[var(--text-primary)]" data-holding-price="${index}">${formatTickerPrice(eq.price)}</strong>
          <span class="border border-hair px-1.5 py-0.2 text-[10px]" data-holding-change="${index}">${eq.uninvested ? '0.00% (QUEUED)' : formatTickerChange(eq.pct)}</span>
        </span>
      `).join('');
      // Populate once so price updates leave the scrolling animation in place.
      track.innerHTML = segment + segment + segment + segment;
      equities.forEach((eq, index) => {
        tickerNodes.set(eq.ticker, {
          prices: track.querySelectorAll(`[data-holding-price="${index}"]`),
          changes: track.querySelectorAll(`[data-holding-change="${index}"]`),
          lastPrice: eq.price,
          lastChange: eq.pct
        });
      });
    }

    function updateHoldingsMarqueeInPlace() {
      equities.forEach(eq => {
        const nodes = tickerNodes.get(eq.ticker);
        if (!nodes) return;
        if (eq.price !== nodes.lastPrice) {
          nodes.prices.forEach(node => { node.textContent = formatTickerPrice(eq.price); });
          nodes.lastPrice = eq.price;
        }
        if (eq.pct !== nodes.lastChange) {
          nodes.changes.forEach(node => { node.textContent = formatTickerChange(eq.pct); });
          nodes.lastChange = eq.pct;
        }
      });
    }

    // Floating stocks = the stocks the pilot recommended today (held, pending or sold today), from /api/pilot/holdings, shown in grey.
    let initialEquities = [];
    let holdingsLoaded = false;

    let holdingsKey = null;
    async function loadHoldings() {
      let next;
      try {
        const res = await fetch('/api/pilot/holdings', { cache: 'no-store' });
        if (!res.ok) return; // keep the last good list
        const data = await res.json();
        next = (data.holdings || []).map(h => ({
          ticker: h.ticker,
          name: { 'HELD': 'Held by the pilot', 'BUY PENDING': 'Queued for open', 'SOLD TODAY': 'Bought and sold today', 'RECOMMENDED': 'About to be invested' }[h.status] || h.status,
          sector: h.sector || 'TECH',
          statusLabel: h.status,
          // Not invested yet: stays on the waterline at 0% (no drift, no market moves).
          uninvested: h.status === 'RECOMMENDED' || h.status === 'BUY PENDING',
          basePrice: h.basePrice,
          pct: h.pct
        }));
      } catch (err) {
        return; // keep the last good list
      }
      holdingsLoaded = true;
      // Only rebuild the animation when the set of stocks changes, so it does not jump every refresh.
      const key = next.map(e => e.ticker + ':' + e.sector + ':' + e.statusLabel).join(',');
      if (key === holdingsKey) {
        updateEquityInspector();
        updateEquityScoreboard();
        return;
      }
      holdingsKey = key;
      initialEquities = next;
      updateSectorCounts();
      resetEquitiesState();
      initHoldingsMarquee();
    }

    function updateSectorCounts() {
      document.querySelectorAll('.eq-sector-btn').forEach(btn => {
        const sec = btn.dataset.sector;
        if (!sec) return;
        const count = sec === 'ALL' ? initialEquities.length : initialEquities.filter(e => e.sector === sec).length;
        btn.textContent = sec + ' (' + count + ')';
      });
    }

    let equities = [];
    let eqActiveSector = 'ALL';
    let eqSelectedTicker = null;
    let eqHoveredTicker = null;
    let eqPaused = false;
    let eqSplashes = [];
    let eqBubbles = [];
    let eqLastFrame = performance.now();

    function resetEquitiesState() {
      equities = initialEquities.map((e, idx) => ({
        ...e,
        pct: e.pct,
        prevPct: e.pct,
        price: Number((e.basePrice * (1 + e.pct / 100)).toFixed(2)),
        xRatio: (idx + 0.8) / (initialEquities.length + 0.6),
        currentY: 0, // initialized on first draw
        vy: 0,
        phase: Math.random() * Math.PI * 2,
        screenX: 0,
        screenY: 0
      }));
      eqSplashes = [];
      eqBubbles = [];
      updateEquityInspector();
      updateEquityScoreboard();
    }

    function getEquityStatusAndAction(pct) {
      if (pct >= 3.5) {
        return {
          status: 'SOARING',
          action: 'Review stocks above their target weight'
        };
      }
      if (pct >= 0.75) {
        return {
          status: 'CLIMBING',
          action: 'Keep the current position'
        };
      }
      if (pct > -0.75) {
        return {
          status: 'TREADING WATER',
          action: 'Watch for changes in price and trading volume'
        };
      }
      if (pct > -3.5) {
        return {
          status: 'SUBMERGING',
          action: 'Review whether to replace the position'
        };
      }
      return {
        status: 'DROWNING',
        action: 'Review the loss before changing the position'
      };
    }

    function updateEquityInspector() {
      if (!document.getElementById('eq-insp-ticker')) return;
      if (!holdingsLoaded) {
        document.getElementById('eq-count-up').textContent = '…';
        document.getElementById('eq-count-down').textContent = '…';
        document.getElementById('eq-top-flyer').textContent = 'Loading…';
        document.getElementById('eq-deep-diver').textContent = 'Loading…';
        return;
      }
      const visible = eqActiveSector === 'ALL' ? equities : equities.filter(e => e.sector === eqActiveSector);
      const eq = visible.find(e => e.ticker === eqSelectedTicker) || visible[0];
      if (!eq) {
        if (!holdingsLoaded) {
          document.getElementById('eq-insp-ticker').textContent = '…';
          document.getElementById('eq-insp-name').textContent = 'Loading stocks…';
          document.getElementById('eq-insp-sector').textContent = '';
          document.getElementById('eq-insp-price').textContent = '—';
          document.getElementById('eq-insp-pct').textContent = '—';
          document.getElementById('eq-insp-pct').style.color = '';
          document.getElementById('eq-insp-status').textContent = 'LOADING';
          document.getElementById('eq-insp-action').textContent = 'Fetching live holdings and queued orders';
          return;
        }
        document.getElementById('eq-insp-ticker').textContent = '—';
        document.getElementById('eq-insp-name').textContent = eqActiveSector === 'ALL' ? 'No stocks held or queued right now' : `No ${eqActiveSector.toLowerCase()} stocks in the current list`;
        document.getElementById('eq-insp-sector').textContent = eqActiveSector === 'ALL' ? '' : eqActiveSector;
        document.getElementById('eq-insp-price').textContent = '—';
        document.getElementById('eq-insp-pct').textContent = '—';
        document.getElementById('eq-insp-pct').style.color = '';
        document.getElementById('eq-insp-status').textContent = 'NONE';
        document.getElementById('eq-insp-action').textContent = eqActiveSector === 'ALL' ? 'Nothing held or queued yet' : 'Switch back to ALL to view active stocks';
        return;
      }
      const meta = getEquityStatusAndAction(eq.pct);
      const sign = eq.pct >= 0 ? '+' : '';
      document.getElementById('eq-insp-ticker').textContent = eq.ticker;
      document.getElementById('eq-insp-name').textContent = eq.name;
      document.getElementById('eq-insp-sector').textContent = eq.sector;
      document.getElementById('eq-insp-price').textContent = '$' + eq.price.toFixed(2);

      const pctEl = document.getElementById('eq-insp-pct');
      pctEl.textContent = `${sign}${eq.pct.toFixed(2)}%`;
      pctEl.style.color = eq.pct >= 0 ? 'var(--signal-up)' : 'var(--signal-down)';

      document.getElementById('eq-insp-status').textContent = meta.status;
      document.getElementById('eq-insp-action').textContent = meta.action;
    }

    function updateEquityScoreboard() {
      if (!document.getElementById('eq-count-up')) return;
      if (!holdingsLoaded) {
        document.getElementById('eq-count-up').textContent = '…';
        document.getElementById('eq-count-down').textContent = '…';
        document.getElementById('eq-top-flyer').textContent = 'Loading…';
        document.getElementById('eq-deep-diver').textContent = 'Loading…';
        return;
      }
      const visible = eqActiveSector === 'ALL'
        ? equities
        : equities.filter(e => e.sector === eqActiveSector);
      const up = visible.filter(e => e.pct > 0);
      const down = visible.filter(e => e.pct < 0);

      document.getElementById('eq-count-up').textContent = up.length;
      document.getElementById('eq-count-down').textContent = down.length;

      if (visible.length === 0) {
        document.getElementById('eq-top-flyer').textContent = '—';
        document.getElementById('eq-deep-diver').textContent = '—';
      } else {
        const sorted = [...visible].sort((a, b) => b.pct - a.pct);
        const top = sorted[0];
        const bot = sorted[sorted.length - 1];
        document.getElementById('eq-top-flyer').textContent = top.pct > 0 ? `${top.ticker} +${top.pct.toFixed(1)}%` : '— (flat)';
        document.getElementById('eq-deep-diver').textContent = bot.pct < 0 ? `${bot.ticker} ${bot.pct.toFixed(1)}%` : '— (flat)';
      }
    }

    function simulateEquityRegime(type) {
      if (type === 'RESET') {
        resetEquitiesState();
        showToast('EQUITY TELEMETRY RESET TO BASELINE');
        return;
      }
      equities.forEach(eq => {
        if (eq.uninvested) return;
        const prev = eq.pct;
        if (type === 'BULL') {
          eq.pct = Math.min(7.8, eq.pct + 2.2 + Math.random() * 2.8);
        } else if (type === 'BEAR') {
          eq.pct = Math.max(-7.8, eq.pct - 2.2 - Math.random() * 2.8);
        }
        eq.price = Number((eq.basePrice * (1 + eq.pct / 100)).toFixed(2));
        if ((prev < 0 && eq.pct >= 0) || (prev >= 0 && eq.pct < 0)) {
          eqSplashes.push({ xRatio: eq.xRatio, radius: 4, alpha: 0.95 });
        }
      });
      updateEquityInspector();
      updateEquityScoreboard();
      showToast(type === 'BULL' ? 'BULL RALLY SIMULATED: EQUITIES ASCENDING' : 'FLASH SELL-OFF SIMULATED: EQUITIES SUBMERGING');
    }

    function toggleEquityPause() {
      eqPaused = !eqPaused;
      const btn = document.getElementById('eq-pause-btn');
      btn.textContent = eqPaused ? 'Resume Feed' : 'Pause Feed';
      btn.className = eqPaused
        ? 'btn-ghost px-3 py-1.5 text-[11px] font-semibold uppercase tracking-wider'
        : 'btn-ink px-3 py-1.5 text-[11px] font-semibold uppercase tracking-wider';
    }

    function bindSectorButtons() {
      document.querySelectorAll('.eq-sector-btn').forEach(btn => {
        if (btn.dataset.bound === '1') return;
        btn.dataset.bound = '1';
        btn.addEventListener('click', () => {
          document.querySelectorAll('.eq-sector-btn').forEach(b => {
            b.className = 'eq-sector-btn btn-ghost px-3 py-1.5 text-[11px] uppercase';
          });
          btn.className = 'eq-sector-btn btn-ink px-3 py-1.5 text-[11px] font-semibold uppercase';
          eqActiveSector = btn.dataset.sector;
          updateEquityInspector();
          updateEquityScoreboard();
        });
      });
    }

    // Live 600ms Equity Micro-Ticks
    setInterval(() => {
      if (eqPaused) return;
      equities.forEach(eq => {
        if (eq.uninvested) return;
        const prev = eq.pct;
        const drift = (Math.random() - 0.5) * 0.72;
        eq.pct = Math.max(-7.8, Math.min(7.8, Number((eq.pct + drift).toFixed(2))));
        eq.price = Number((eq.basePrice * (1 + eq.pct / 100)).toFixed(2));

        // Trigger waterline splash when crossing 0.00%
        if ((prev < 0 && eq.pct >= 0) || (prev >= 0 && eq.pct < 0)) {
          eqSplashes.push({ xRatio: eq.xRatio, radius: 5, alpha: 0.9 });
        }
      });
      updateEquityInspector();
      updateEquityScoreboard();
    }, 600);

    let eqCanvas = null;
    let eqCtx = null;
    let eqAnimRunning = false;

    function mountEquityCanvas() {
      const el = document.getElementById('equityAltitudeCanvas');
      if (!el) return;
      bindSectorButtons();
      if (el !== eqCanvas) {
        eqCanvas = el;
        eqCtx = eqCanvas.getContext('2d');
        eqCanvas.addEventListener('mousemove', (e) => {
          const rect = eqCanvas.getBoundingClientRect();
          const mx = e.clientX - rect.left;
          const my = e.clientY - rect.top;
          let found = null;
          if (!holdingsLoaded) {
        document.getElementById('eq-count-up').textContent = '…';
        document.getElementById('eq-count-down').textContent = '…';
        document.getElementById('eq-top-flyer').textContent = 'Loading…';
        document.getElementById('eq-deep-diver').textContent = 'Loading…';
        return;
      }
      const visible = eqActiveSector === 'ALL' ? equities : equities.filter(eq => eq.sector === eqActiveSector);
          for (const eq of visible) {
            if (Math.hypot(mx - eq.screenX, my - eq.screenY) < 28) {
              found = eq.ticker;
              break;
            }
          }
          eqHoveredTicker = found;
        });
        eqCanvas.addEventListener('mouseleave', () => {
          eqHoveredTicker = null;
        });
        eqCanvas.addEventListener('click', (e) => {
          const rect = eqCanvas.getBoundingClientRect();
          const mx = e.clientX - rect.left;
          const my = e.clientY - rect.top;
          if (!holdingsLoaded) {
        document.getElementById('eq-count-up').textContent = '…';
        document.getElementById('eq-count-down').textContent = '…';
        document.getElementById('eq-top-flyer').textContent = 'Loading…';
        document.getElementById('eq-deep-diver').textContent = 'Loading…';
        return;
      }
      const visible = eqActiveSector === 'ALL' ? equities : equities.filter(eq => eq.sector === eqActiveSector);
          for (const eq of visible) {
            if (Math.hypot(mx - eq.screenX, my - eq.screenY) < 30) {
              eqSelectedTicker = eq.ticker;
              updateEquityInspector();
              break;
            }
          }
        });
      }
      updateSectorCounts();
      updateEquityInspector();
      updateEquityScoreboard();
      if (!eqAnimRunning) {
        eqAnimRunning = true;
        eqLastFrame = performance.now();
        requestAnimationFrame(animateEquityAltitude);
      }
    }
    window.__anchorlineMountStockMovement = mountEquityCanvas;

    function animateEquityAltitude(now) {
      const current = document.getElementById('equityAltitudeCanvas');
      if (!current) {
        eqCanvas = null;
        eqCtx = null;
        eqAnimRunning = false;
        return;
      }
      if (current !== eqCanvas) {
        mountEquityCanvas();
      }
      const dt = Math.min(45, now - eqLastFrame);
      eqLastFrame = now;
      const t = now * 0.001;

      const dpr = window.devicePixelRatio || 1;
      const rect = eqCanvas.getBoundingClientRect();
      if (eqCtx && rect.width > 0 && rect.height > 0) {
        if (eqCanvas.width !== Math.round(rect.width * dpr) || eqCanvas.height !== Math.round(rect.height * dpr)) {
          eqCanvas.width = Math.round(rect.width * dpr);
          eqCanvas.height = Math.round(rect.height * dpr);
        }

        eqCtx.save();
        eqCtx.scale(dpr, dpr);

        const w = rect.width;
        const h = rect.height;
        const waterY = h * 0.5;
        const maxRangePct = 8.0;
        const usableHalfH = h * 0.41;

        const light = isLightMode();
        const bg = light ? '#FFFFFF' : '#000000';
        const ink = light ? '#000000' : '#FFFFFF';
        const muted = light ? '#737373' : '#666666';
        const gridColor = light ? 'rgba(0,0,0,0.08)' : 'rgba(255,255,255,0.08)';
        const upColor = light ? '#059669' : '#34D399';
        const downColor = light ? '#DC2626' : '#F87171';

        // 1. Sky Background
        eqCtx.fillStyle = bg;
        eqCtx.fillRect(0, 0, w, h);

        // 2. Underwater Translucent Layered Shading
        const waterGrad = eqCtx.createLinearGradient(0, waterY, 0, h);
        if (light) {
          waterGrad.addColorStop(0, 'rgba(15, 23, 42, 0.05)');
          waterGrad.addColorStop(1, 'rgba(15, 23, 42, 0.16)');
        } else {
          waterGrad.addColorStop(0, 'rgba(255, 255, 255, 0.04)');
          waterGrad.addColorStop(1, 'rgba(255, 255, 255, 0.11)');
        }

        eqCtx.beginPath();
        eqCtx.moveTo(0, h);
        for (let x = 0; x <= w; x += 12) {
          const wave = Math.sin(x * 0.015 + t * 1.6) * 4 + Math.cos(x * 0.008 - t * 1.1) * 2.5;
          eqCtx.lineTo(x, waterY + wave);
        }
        eqCtx.lineTo(w, h);
        eqCtx.closePath();
        eqCtx.fillStyle = waterGrad;
        eqCtx.fill();

        // 3. Altitude & Depth Gridlines (+6%, +4%, +2%, -2%, -4%, -6%)
        eqCtx.font = '9.5px "JetBrains Mono", monospace';
        eqCtx.textAlign = 'right';
        [6, 4, 2, -2, -4, -6].forEach(lvl => {
          const gy = waterY - (lvl / maxRangePct) * usableHalfH;
          eqCtx.strokeStyle = gridColor;
          eqCtx.lineWidth = 1;
          eqCtx.setLineDash([3, 5]);
          eqCtx.beginPath();
          eqCtx.moveTo(0, gy);
          eqCtx.lineTo(w, gy);
          eqCtx.stroke();
          eqCtx.setLineDash([]);

          eqCtx.fillStyle = muted;
          eqCtx.fillText((lvl > 0 ? '+' : '') + lvl + '%', w - 12, gy - 4);
        });

        // 4. Multi-Layered Animated Waterline (0.00% Baseline)
        eqCtx.beginPath();
        for (let x = 0; x <= w; x += 10) {
          const wave = Math.sin(x * 0.015 + t * 1.6) * 4 + Math.cos(x * 0.008 - t * 1.1) * 2.5;
          if (x === 0) eqCtx.moveTo(x, waterY + wave);
          else eqCtx.lineTo(x, waterY + wave);
        }
        eqCtx.strokeStyle = ink;
        eqCtx.lineWidth = 1.6;
        eqCtx.stroke();

        // Secondary subtle wave
        eqCtx.beginPath();
        for (let x = 0; x <= w; x += 12) {
          const wave2 = Math.sin(x * 0.02 - t * 1.3) * 3;
          if (x === 0) eqCtx.moveTo(x, waterY + 4 + wave2);
          else eqCtx.lineTo(x, waterY + 4 + wave2);
        }
        eqCtx.strokeStyle = muted;
        eqCtx.lineWidth = 0.8;
        eqCtx.stroke();

        // 0.00% Waterline Label
        eqCtx.fillStyle = ink;
        eqCtx.textAlign = 'right';
        eqCtx.font = 'bold 9.5px "JetBrains Mono", monospace';
        eqCtx.fillText('0.00% WATERLINE', w - 12, waterY - 8);

        // 5. Render Waterline Splashes
        eqSplashes.forEach(sp => {
          sp.radius += dt * 0.055;
          sp.alpha -= dt * 0.0012;
          if (sp.alpha > 0) {
            const sx = sp.xRatio * w;
            eqCtx.save();
            eqCtx.strokeStyle = ink;
            eqCtx.globalAlpha = Math.max(0, sp.alpha);
            eqCtx.lineWidth = 1.25;
            eqCtx.beginPath();
            eqCtx.ellipse(sx, waterY, sp.radius * 1.8, sp.radius * 0.45, 0, 0, Math.PI * 2);
            eqCtx.stroke();
            eqCtx.restore();
          }
        });
        eqSplashes = eqSplashes.filter(sp => sp.alpha > 0);

        // 6. Update & Render Rising Underwater Bubbles
        if (!holdingsLoaded) {
        document.getElementById('eq-count-up').textContent = '…';
        document.getElementById('eq-count-down').textContent = '…';
        document.getElementById('eq-top-flyer').textContent = 'Loading…';
        document.getElementById('eq-deep-diver').textContent = 'Loading…';
        return;
      }
      const visible = eqActiveSector === 'ALL'
          ? equities
          : equities.filter(eq => eq.sector === eqActiveSector);

        visible.forEach(eq => {
          if (eq.pct < -0.3 && Math.random() < 0.06 && eq.screenY > waterY + 8) {
            eqBubbles.push({
              x: eq.screenX + (Math.random() - 0.5) * 14,
              y: eq.screenY - 6,
              r: 1.5 + Math.random() * 2.2,
              vy: 0.03 + Math.random() * 0.03,
              alpha: 0.65
            });
          }
        });

        eqBubbles.forEach(b => {
          b.y -= b.vy * dt;
          b.x += Math.sin(t * 4 + b.y * 0.08) * 0.25;
          if (b.y <= waterY + 3) b.alpha = 0;
          if (b.alpha > 0) {
            eqCtx.save();
            eqCtx.strokeStyle = ink;
            eqCtx.globalAlpha = b.alpha * 0.55;
            eqCtx.lineWidth = 1;
            eqCtx.beginPath();
            eqCtx.arc(b.x, b.y, b.r, 0, Math.PI * 2);
            eqCtx.stroke();
            eqCtx.restore();
          }
        });
        eqBubbles = eqBubbles.filter(b => b.alpha > 0);

        // 7. Render Each Visible Equity (Flying Above / Sinking Below)
        const padX = Math.max(46, w * 0.055);
        const spanW = w - padX * 2;

        visible.forEach((eq, idx) => {
          const targetX = visible.length === 1
            ? w / 2
            : padX + (idx / (visible.length - 1)) * spanW;

          const targetY = waterY - (eq.pct / maxRangePct) * usableHalfH;
          if (eq.currentY === 0) eq.currentY = targetY;

          // Spring-damped vertical physics
          const force = (targetY - eq.currentY) * 0.06;
          eq.vy = (eq.vy + force) * 0.78;
          eq.currentY += eq.vy;

          const isFlying = eq.pct >= 0;
          const bobX = isFlying
            ? Math.sin(t * 1.4 + eq.phase) * 2
            : Math.sin(t * 2.1 + eq.phase) * 4.5; // underwater drag sway
          const bobY = isFlying
            ? Math.sin(t * 2.6 + eq.phase) * 3.5
            : Math.cos(t * 1.7 + eq.phase) * 2.5;

          const sx = targetX + bobX;
          const sy = eq.currentY + bobY;
          eq.screenX = sx;
          eq.screenY = sy;

          const isSelected = eq.ticker === eqSelectedTicker;
          const isHovered = eq.ticker === eqHoveredTicker;
          const accent = light ? '#737373' : '#9CA3AF'; // grey: held or pending by the pilot

          // Vertical Altitude / Depth Tether to Waterline
          eqCtx.save();
          eqCtx.strokeStyle = isSelected || isHovered ? accent : gridColor;
          eqCtx.lineWidth = isSelected || isHovered ? 1.25 : 1;
          eqCtx.setLineDash([2, 3]);
          eqCtx.beginPath();
          eqCtx.moveTo(sx, waterY);
          eqCtx.lineTo(sx, sy);
          eqCtx.stroke();
          eqCtx.restore();

          if (isFlying) {
            // Subtle Ascending Contrails / Wind Streaks
            eqCtx.save();
            eqCtx.strokeStyle = accent;
            eqCtx.globalAlpha = 0.35;
            eqCtx.lineWidth = 1;
            eqCtx.beginPath();
            eqCtx.moveTo(sx - 6, sy + 14);
            eqCtx.lineTo(sx - 6, sy + 24 + Math.min(18, eq.pct * 3));
            eqCtx.moveTo(sx + 6, sy + 14);
            eqCtx.lineTo(sx + 6, sy + 22 + Math.min(14, eq.pct * 2.5));
            eqCtx.stroke();
            eqCtx.restore();

            // Minimalist Geometric Glider Wings above badge
            const wingSpan = 16 + Math.min(10, eq.pct * 1.4);
            const wingFlap = Math.sin(t * 5 + eq.phase) * 2.5;
            eqCtx.save();
            eqCtx.strokeStyle = isSelected || isHovered ? ink : accent;
            eqCtx.lineWidth = 1.5;
            eqCtx.beginPath();
            eqCtx.moveTo(sx - wingSpan, sy - 11 + wingFlap);
            eqCtx.lineTo(sx, sy - 18);
            eqCtx.lineTo(sx + wingSpan, sy - 11 + wingFlap);
            eqCtx.stroke();
            eqCtx.restore();
          } else {
            // Downward Anchor / Sinking Chevron below badge
            eqCtx.save();
            eqCtx.strokeStyle = isSelected || isHovered ? ink : accent;
            eqCtx.lineWidth = 1.3;
            eqCtx.beginPath();
            eqCtx.moveTo(sx - 8, sy + 14);
            eqCtx.lineTo(sx, sy + 20);
            eqCtx.lineTo(sx + 8, sy + 14);
            eqCtx.stroke();
            eqCtx.restore();
          }

          // Crisp Architectural Ticker Badge
          const badgeW = 54;
          const badgeH = 22;
          eqCtx.fillStyle = isSelected ? ink : bg;
          eqCtx.fillRect(sx - badgeW / 2, sy - badgeH / 2, badgeW, badgeH);
          eqCtx.strokeStyle = isSelected || isHovered ? ink : accent;
          eqCtx.lineWidth = isSelected || isHovered ? 2 : 1.25;
          eqCtx.strokeRect(sx - badgeW / 2, sy - badgeH / 2, badgeW, badgeH);

          // Ticker Label
          eqCtx.fillStyle = isSelected ? bg : ink;
          eqCtx.font = 'bold 10px "JetBrains Mono", monospace';
          eqCtx.textAlign = 'center';
          eqCtx.fillText(eq.ticker, sx, sy + 3.5);

          // Live % Pill right under/over badge
          eqCtx.fillStyle = accent;
          eqCtx.font = 'bold 9px "JetBrains Mono", monospace';
          const pctText = (eq.pct >= 0 ? '+' : '') + eq.pct.toFixed(1) + '%';
          eqCtx.fillText(pctText, sx, isFlying ? sy - 23 : sy + 31);
        });

        // 8. Hover Tooltip
        if (eqHoveredTicker) {
          const hEq = visible.find(e => e.ticker === eqHoveredTicker);
          if (hEq) {
            const meta = getEquityStatusAndAction(hEq.pct);
            const tipW = 190, tipH = 56;
            let tx = hEq.screenX + 34;
            if (tx + tipW > w - 12) tx = hEq.screenX - tipW - 34;
            let ty = Math.max(12, Math.min(h - tipH - 12, hEq.screenY - tipH / 2));

            eqCtx.fillStyle = bg;
            eqCtx.fillRect(tx, ty, tipW, tipH);
            eqCtx.strokeStyle = ink;
            eqCtx.lineWidth = 1.25;
            eqCtx.strokeRect(tx, ty, tipW, tipH);

            eqCtx.textAlign = 'left';
            eqCtx.fillStyle = ink;
            eqCtx.font = 'bold 10.5px "JetBrains Mono", monospace';
            eqCtx.fillText(`${hEq.ticker} • $${hEq.price.toFixed(2)}`, tx + 10, ty + 18);

            eqCtx.fillStyle = hEq.pct >= 0 ? upColor : downColor;
            eqCtx.font = 'bold 10px "JetBrains Mono", monospace';
            eqCtx.fillText(`${hEq.pct >= 0 ? '+' : ''}${hEq.pct.toFixed(2)}% [${meta.status}]`, tx + 10, ty + 34);

            eqCtx.fillStyle = muted;
            eqCtx.font = '9px "JetBrains Mono", monospace';
            eqCtx.fillText(hEq.name.slice(0, 24), tx + 10, ty + 48);
          }
        }

        eqCtx.restore();
      }
      requestAnimationFrame(animateEquityAltitude);
    }

    loadHoldings();
    setInterval(loadHoldings, 60000);

    function showToast(msg) {
      const container = document.getElementById('toast-container');
      const toast = document.createElement('div');
      toast.className = 'pointer-events-auto border border-ink surface-canvas px-4 py-3 font-mono text-[11px] font-semibold shadow-2xl flex items-center justify-between gap-3';
      toast.innerHTML = `<span>${msg}</span><span class="h-2 w-2 bg-current shrink-0"></span>`;
      container.appendChild(toast);
      setTimeout(() => {
        toast.style.opacity = '0';
        toast.style.transition = 'opacity 0.25s ease';
        setTimeout(() => toast.remove(), 250);
      }, 3400);
    }


setInterval(updateHoldingsMarqueeInPlace,450);
mountEquityCanvas();
// Also watch for Next.js client-side navigation re-mounting the canvas.
new MutationObserver(() => {
  const el = document.getElementById('equityAltitudeCanvas');
  if (el && el !== eqCanvas) mountEquityCanvas();
}).observe(document.body, { childList: true, subtree: true });